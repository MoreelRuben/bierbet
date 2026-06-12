// server.js
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const path = require('path');
const { initDB } = require('./database');

const app = express();
const PORT = process.env.PORT || 4000;

app.set('view engine', 'ejs');
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));
app.use(session({
    secret: 'satirical-secret-key',
    resave: false,
    saveUninitialized: false
}));

let db;
initDB().then(database => { db = database; });

// --- MIDDLEWARES ---
const checkAuth = (req, res, next) => {
    if (!req.session.userId) return res.redirect('/login');
    if (!req.session.isApproved) return res.send("<h1>Account pending admin approval!</h1><a href='/login'>Back</a>");
    next();
};

const checkAdmin = (req, res, next) => {
    if (!req.session.isAdmin) return res.status(403).send("Unauthorized");
    next();
};

// --- ROUTES ---

// Login/Register Pages
app.get('/login', (req, res) => res.render('login', { error: null }));
app.get('/register', (req, res) => res.render('register', { error: null }));

app.post('/register', async (req, res) => {
    const { username, password } = req.body;
    try {
        const hashedPassword = await bcrypt.hash(password, 10);
        await db.run('INSERT INTO users (username, password) VALUES (?, ?)', [username, hashedPassword]);
        res.render('login', { error: 'Registration successful! Wait for admin approval.' });
    } catch (e) {
        res.render('register', { error: 'Username already taken.' });
    }
});

app.post('/login', async (req, res) => {
    const { username, password } = req.body;
    const user = await db.get('SELECT * FROM users WHERE username = ?', [username]);
    if (user && await bcrypt.compare(password, user.password)) {
        req.session.userId = user.id;
        req.session.username = user.username;
        req.session.isApproved = user.is_approved;
        req.session.isAdmin = user.is_admin;
        return res.redirect('/');
    }
    res.render('login', { error: 'Invalid credentials' });
});

app.get('/logout', (req, res) => { req.session.destroy(); res.redirect('/login'); });

// Place a Wager
app.post('/place-bet', checkAuth, async (req, res) => {
    const { betId, optionId, amount } = req.body;
    const betAmount = parseInt(amount);

    if (betAmount <= 0) return res.send("Ongeldige inzet.");

    // We controleren NIET meer of de gebruiker genoeg punten heeft. Iedereen mag diep in de min!
    await db.run('UPDATE users SET points = points - ? WHERE id = ?', [betAmount, req.session.userId]);
    await db.run('INSERT INTO wagers (user_id, bet_id, option_id, amount) VALUES (?, ?, ?, ?)', 
        [req.session.userId, betId, optionId, betAmount]);

    res.redirect('/');
});

// --- ADMIN PANEL ---
app.get('/admin', checkAuth, checkAdmin, async (req, res) => {
    const pendingUsers = await db.all('SELECT * FROM users WHERE is_approved = 0');
    const openBets = await db.all('SELECT * FROM bets WHERE is_open = 1');
    
    for (let bet of openBets) {
        bet.options = await db.all('SELECT * FROM options WHERE bet_id = ?', [bet.id]);
    }

    res.render('admin', { pendingUsers, openBets });
});

// Admin action: Approve User
app.post('/admin/approve/:id', checkAuth, checkAdmin, async (req, res) => {
    await db.run('UPDATE users SET is_approved = 1 WHERE id = ?', [req.params.id]);
    res.redirect('/admin');
});

// Admin action: Create Bet
app.post('/admin/create-bet', checkAuth, checkAdmin, async (req, res) => {
    const { title, description, options } = req.body;
    const result = await db.run('INSERT INTO bets (title, description) VALUES (?, ?)', [title, description]);
    const betId = result.lastID;

    const optionsArray = options.split(',').map(o => o.trim());
    for (let opt of optionsArray) {
        if (opt) await db.run('INSERT INTO options (bet_id, text) VALUES (?, ?)', [betId, opt]);
    }
    res.redirect('/admin');
});

// Admin action: Resolve Bet (Distribute winnings based on locked odds)
app.post('/admin/resolve-bet', checkAuth, checkAdmin, async (req, res) => {
    const { betId, winningOptionId } = req.body;

    const totalPoolRes = await db.get('SELECT SUM(amount) as total FROM wagers WHERE bet_id = ?', [betId]);
    const totalPool = totalPoolRes.total || 0;

    const winningPoolRes = await db.get('SELECT SUM(amount) as total FROM wagers WHERE option_id = ?', [winningOptionId]);
    const winningPool = winningPoolRes.total || 0;

    if (totalPool > 0 && winningPool > 0) {
        const payoutRatio = totalPool / winningPool;
        const winners = await db.all('SELECT * FROM wagers WHERE option_id = ?', [winningOptionId]);
        
        for (let winner of winners) {
            const winnings = Math.round(winner.amount * payoutRatio);
            await db.run('UPDATE users SET points = points + ? WHERE id = ?', [winnings, winner.user_id]);
        }
    }

    // Close the bet
    await db.run('UPDATE bets SET is_open = 0, winning_option_id = ? WHERE id = ?', [winningOptionId, betId]);
    res.redirect('/admin');
});

// Replace your app.get('/') route with this enhanced version:
app.get('/', checkAuth, async (req, res) => {
    const user = await db.get('SELECT * FROM users WHERE id = ?', [req.session.userId]);
    const activeBets = await db.all('SELECT * FROM bets WHERE is_open = 1');
    const allUsers = await db.all('SELECT id, username FROM users WHERE is_approved = 1 AND id != ?', [req.session.userId]);
    
    // Calculate dynamic odds for active bets
    for (let bet of activeBets) {
        bet.options = await db.all('SELECT * FROM options WHERE bet_id = ?', [bet.id]);
        const totalPoolResult = await db.get('SELECT SUM(amount) as total FROM wagers WHERE bet_id = ?', [bet.id]);
        const totalPool = totalPoolResult.total || 0;
        bet.totalPool = totalPool;

        for (let option of bet.options) {
            const optionPoolResult = await db.get('SELECT SUM(amount) as total FROM wagers WHERE option_id = ?', [option.id]);
            const optionPool = optionPoolResult.total || 0;
            option.odds = optionPool > 0 ? (totalPool / optionPool).toFixed(2) : "Geen pinten";
            option.totalBet = optionPool;
        }
    }

    // Fetch User's Personal Betting History
    // Geschiedenis ophalen INCLUSIEF berekening van potentiële/behaalde winst
    const rawHistory = await db.all(`
        SELECT w.amount, o.text as picked_option, b.title as bet_title, b.is_open, b.winning_option_id, w.option_id, b.id as bet_id
        FROM wagers w
        JOIN bets b ON w.bet_id = b.id
        JOIN options o ON w.option_id = o.id
        WHERE w.user_id = ? 
        ORDER BY w.id DESC
    `, [req.session.userId]);

    const history = [];
    for (let item of rawHistory) {
        // Bereken de exacte odds op het moment van sluiten of live weergave
        const totalPoolRes = await db.get('SELECT SUM(amount) as total FROM wagers WHERE bet_id = ?', [item.bet_id]);
        const optPoolRes = await db.get('SELECT SUM(amount) as total FROM wagers WHERE option_id = ?', [item.option_id]);
        const odds = optPoolRes.total > 0 ? (totalPoolRes.total / optPoolRes.total) : 0;
        
        // Winst = (Inzet * multiplier) - Inzet
        const potentialWinnings = Math.round(item.amount * odds) - item.amount;

        history.push({
            ...item,
            winnings: potentialWinnings > 0 ? potentialWinnings : 0
        });
    }

    const leaderboard = await db.all('SELECT username, points FROM users WHERE is_approved = 1 ORDER BY points DESC');

    res.render('dashboard', { user: user, bets: activeBets, history: history, allUsers: allUsers, leaderboard: leaderboard });
});

// --- PINTEN TRAKTEREN (STORTEN NAAR ANDEREN) ---
app.post('/stort', checkAuth, async (req, res) => {
    const { toUserId, amount } = req.body;
    const pintenAmount = parseInt(amount);

    if (pintenAmount <= 0) return res.send("Biermisbruik: Je moet wel een positief aantal pinten invoeren.");
    
    // Voorkom dat mensen op magische wijze naar zichzelf sluizen
    if (parseInt(toUserId) === req.session.userId) {
        return res.send("Je kunt geen bier aan jezelf geven om je saldo te boosten. Geef een biertje aan een vriend!");
    }

    // JOUW saldo stijgt (je hebt getrakteerd, dus je krijgt nog bier tegoed)
    await db.run('UPDATE users SET points = points + ? WHERE id = ?', [pintenAmount, req.session.userId]);
    
    // ZIJN saldo daalt (hij heeft gedronken, dus hij staat in het krijt)
    await db.run('UPDATE users SET points = points - ? WHERE id = ?', [pintenAmount, toUserId]);
    
    // Log de transactie
    await db.run('INSERT INTO transactions (from_user_id, to_user_id, amount) VALUES (?, ?, ?)', 
        [req.session.userId, toUserId, pintenAmount]);

    res.redirect('/');
});


app.listen(PORT, () => console.log(`🚀 Satirical Betting platform running on port ${PORT}`));
// database.js
const sqlite3 = require('sqlite3');
const { open } = require('sqlite');

async function initDB() {
    const db = await open({
        filename: './database.sqlite',
        driver: sqlite3.Database
    });

    // Users Table (Starts with 1000 satirical points, approved = 0 by default)
    await db.exec(`
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE,
            password TEXT,
            points INTEGER DEFAULT 0,
            is_approved INTEGER DEFAULT 0,
            is_admin INTEGER DEFAULT 0
        )
    `);

    // Bets Table (e.g., "Will Dave cry at the movie?")
    await db.exec(`
        CREATE TABLE IF NOT EXISTS bets (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT,
            description TEXT,
            is_open INTEGER DEFAULT 1,
            winning_option_id INTEGER DEFAULT NULL
        )
    `);

    // Options for Bets (e.g., "Yes", "No", "He'll pass out instead")
    await db.exec(`
        CREATE TABLE IF NOT EXISTS options (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            bet_id INTEGER,
            text TEXT,
            FOREIGN KEY(bet_id) REFERENCES bets(id)
        )
    `);

    // User Wagers
    await db.exec(`
        CREATE TABLE IF NOT EXISTS wagers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER,
            bet_id INTEGER,
            option_id INTEGER,
            amount INTEGER,
            FOREIGN KEY(user_id) REFERENCES users(id),
            FOREIGN KEY(bet_id) REFERENCES bets(id),
            FOREIGN KEY(option_id) REFERENCES options(id)
        )
    `);

    // Voeg dit toe onder je andere CREATE TABLE statements in database.js
    await db.exec(`
        CREATE TABLE IF NOT EXISTS transactions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            from_user_id INTEGER,
            to_user_id INTEGER,
            amount INTEGER,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY(from_user_id) REFERENCES users(id),
            FOREIGN KEY(to_user_id) REFERENCES users(id)
        )
    `);

    // Create a default admin account if it doesn't exist (Password: admin123)
    const bcrypt = require('bcryptjs');
    const adminExists = await db.get('SELECT * FROM users WHERE username = "admin"');
    if (!adminExists) {
        const hashedPassword = await bcrypt.hash('admin123', 10);
        await db.run('INSERT INTO users (username, password, is_approved, is_admin) VALUES ("admin", ?, 1, 1)', [hashedPassword]);
        console.log("👉 Admin account created! User: admin | Pass: admin123");
    }

    return db;
}

module.exports = { initDB };
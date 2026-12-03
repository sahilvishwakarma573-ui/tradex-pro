
import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

import { pool, initDb } from './db.js';

const app = express();

const PORT = process.env.PORT || 4000;
const secret = process.env.JWT_SECRET;

if (!secret) {
  throw new Error('JWT_SECRET is missing in environment variables');
}

app.use(cors({
  origin: process.env.CLIENT_ORIGIN
    ? process.env.CLIENT_ORIGIN.split(',').map(x => x.trim())
    : true
}));

app.use(express.json({ limit: '32kb' }));

// JWT TOKEN
const token = user => jwt.sign(
  { id: user.id, email: user.email },
  secret,
  { expiresIn: '7d' }
);

// AUTH MIDDLEWARE
function auth(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const accessToken = header.replace(/^Bearer\s+/i, '');

    req.user = jwt.verify(accessToken, secret);
    next();
  } catch {
    res.status(401).json({ error: 'Please log in' });
  }
}

// HEALTH CHECK
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    service: 'TradeX Pro'
  });
});

// REGISTER
app.post('/api/auth/register', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');

    if (
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      password.length < 10
    ) {
      return res.status(400).json({
        error: 'Valid email and password (10+ characters) required'
      });
    }

    const hash = await bcrypt.hash(password, 12);

    const result = await pool.query(
      'INSERT INTO users(email,password_hash) VALUES($1,$2) RETURNING id,email',
      [email, hash]
    );

    await pool.query(
      'INSERT INTO paper_accounts(user_id,balance) VALUES($1,10000)',
      [result.rows[0].id]
    );

    res.json({
      token: token(result.rows[0]),
      user: result.rows[0]
    });

  } catch (error) {
    console.error('Registration error:', error);

    res.status(400).json({
      error: error.code === '23505'
        ? 'Email already registered'
        : 'Registration failed'
    });
  }
});

// LOGIN
app.post('/api/auth/login', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');

    const result = await pool.query(
      'SELECT * FROM users WHERE email=$1',
      [email]
    );

    if (
      !result.rowCount ||
      !await bcrypt.compare(password, result.rows[0].password_hash)
    ) {
      return res.status(401).json({
        error: 'Invalid credentials'
      });
    }

    const user = result.rows[0];

    res.json({
      token: token(user),
      user: {
        id: user.id,
        email: user.email
      }
    });

  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Login failed' });
  }
});

// PAPER ACCOUNT
app.get('/api/paper/account', auth, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT balance FROM paper_accounts WHERE user_id=$1',
      [req.user.id]
    );

    res.json({
      balance: Number(result.rows[0]?.balance ?? 10000),
      currency: 'USDT'
    });

  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Account unavailable' });
  }
});

// PAPER ORDERS HISTORY
app.get('/api/paper/orders', auth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id,symbol,side,quantity,price,notional,created_at
       FROM paper_orders
       WHERE user_id=$1
       ORDER BY id DESC
       LIMIT 100`,
      [req.user.id]
    );

    res.json(result.rows);

  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Orders unavailable' });
  }
});

// CREATE PAPER ORDER
app.post('/api/paper/orders', auth, async (req, res) => {
  const symbol = String(req.body.symbol || '').toUpperCase();
  const side = String(req.body.side || '').toLowerCase();
  const qty = Number(req.body.quantity);
  const price = Number(req.body.price);

  if (
    !/^[A-Z0-9]{3,20}\/?[A-Z0-9]{2,10}$/.test(symbol) ||
    !['buy', 'sell'].includes(side) ||
    !(qty > 0) ||
    !(price > 0) ||
    !Number.isFinite(qty * price)
  ) {
    return res.status(400).json({ error: 'Invalid order' });
  }

  const notional = qty * price;

  if (notional > 100000) {
    return res.status(400).json({
      error: 'Paper order limit is 100,000 USDT'
    });
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const account = await client.query(
      'SELECT balance FROM paper_accounts WHERE user_id=$1 FOR UPDATE',
      [req.user.id]
    );

    if (!account.rowCount) {
      throw new Error('Paper account not found');
    }

    const balance = Number(account.rows[0].balance);

    if (side === 'buy' && notional > balance) {
      throw new Error('Insufficient paper balance');
    }

    const nextBalance = side === 'buy'
      ? balance - notional
      : balance + notional;

    await client.query(
      'UPDATE paper_accounts SET balance=$1 WHERE user_id=$2',
      [nextBalance, req.user.id]
    );

    const order = await client.query(
      `INSERT INTO paper_orders
       (user_id,symbol,side,quantity,price,notional)
       VALUES($1,$2,$3,$4,$5,$6)
       RETURNING *`,
      [req.user.id, symbol, side, qty, price, notional]
    );

    await client.query('COMMIT');

    res.json({
      order: order.rows[0],
      balance: nextBalance
    });

  } catch (error) {
    await client.query('ROLLBACK');

    res.status(400).json({
      error: error.message
    });

  } finally {
    client.release();
  }
});

// BINANCE TICKER
app.get('/api/market/ticker/:symbol', async (req, res) => {
  try {
    const symbol = req.params.symbol.toUpperCase().replace('/', '');

    const response = await fetch(
      'https://api.binance.com/api/v3/ticker/price?symbol=' +
      encodeURIComponent(symbol)
    );

    if (!response.ok) throw new Error('Binance error');

    res.json(await response.json());

  } catch (error) {
    console.error(error);
    res.status(502).json({
      error: 'Market data unavailable'
    });
  }
});

// BINANCE CANDLE DATA
app.get('/api/market/klines/:symbol', async (req, res) => {
  try {
    const interval = String(req.query.interval || '1h');

    if (!['1m', '5m', '15m', '1h', '4h', '1d'].includes(interval)) {
      return res.status(400).json({
        error: 'Invalid interval'
      });
    }

    const symbol = req.params.symbol.toUpperCase().replace('/', '');

    const url =
      `https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=300`;

    const response = await fetch(url);

    if (!response.ok) throw new Error('Binance error');

    const data = await response.json();

    res.json(data.map(k => ({
      time: Math.floor(k[0] / 1000),
      open: Number(k[1]),
      high: Number(k[2]),
      low: Number(k[3]),
      close: Number(k[4])
    })));

  } catch (error) {
    console.error(error);
    res.status(502).json({
      error: 'Candles unavailable for this symbol/provider'
    });
  }
});

// LIVE TRADING REMAINS DISABLED
app.post('/api/live/order', auth, (req, res) => {
  res.status(403).json({
    error: 'Live trading is disabled'
  });
});

// START SERVER
async function startServer() {
  try {
    await initDb();

    app.listen(PORT, () => {
      console.log('TradeX Pro API running on port ' + PORT);
    });

  } catch (error) {
    console.error('Server startup failed:', error);
    process.exit(1);
  }
}

startServer();
  


app.post('/api/paper/orders', auth, async (q, s) => {
  const symbol = String(q.body.symbol || '').toUpperCase();
  const side = String(q.body.side || '').toLowerCase();
  const qty = Number(q.body.quantity);
  const price = Number(q.body.price);

  if (
    !/^[A-Z0-9]{3,20}\/?[A-Z0-9]{2,10}$/.test(symbol) ||
    !['buy', 'sell'].includes(side) ||
    !(qty > 0) ||
    !(price > 0) ||
    !Number.isFinite(qty * price)
  ) {
    return s.status(400).json({ error: 'Invalid order' });
  }

  const n = qty * price;

  if (n > 100000) {
    return s.status(400).json({
      error: 'Paper order limit is 100,000 USDT'
    });
  }

  const c = await pool.connect();

  try {
    await c.query('BEGIN');

    const a = await c.query(
      'SELECT balance FROM paper_accounts WHERE user_id=$1 FOR UPDATE',
      [q.user.id]
    );

    if (!a.rowCount) {
      throw new Error('Paper account not found');
    }

    const b = Number(a.rows[0].balance);

    if (side === 'buy' && n > b) {
      throw new Error('Insufficient paper balance');
    }

    const next = side === 'buy' ? b - n : b + n;

    await c.query(
      'UPDATE paper_accounts SET balance=$1 WHERE user_id=$2',
      [next, q.user.id]
    );

    const o = await c.query(
      `INSERT INTO paper_orders
      (user_id,symbol,side,quantity,price,notional)
      VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
      [q.user.id, symbol, side, qty, price, n]
    );

    await c.query('COMMIT');

    s.json({
      order: o.rows[0],
      balance: next
    });

  } catch (e) {
    await c.query('ROLLBACK');

    s.status(400).json({
      error: e.message
    });

  } finally {
    c.release();
  }
});

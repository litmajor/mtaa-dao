import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

vi.mock('../middleware/auth', () => ({
  authenticateToken: (req: any, res: any, next: any) => {
    const u = req.headers['x-user'];
    if (!u) return res.status(401).json({ error: 'unauthenticated' });
    req.user = { id: String(u) };
    next();
  },
}));
vi.mock('../utils/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../services/notificationService', () => ({ notificationService: { send: vi.fn(), createNotification: vi.fn() } }));
vi.mock('../services/yukiAlertNotifier', () => ({}), { virtual: true } as any);

async function app() {
  const { default: router } = await import('../routes/v1/yuki/alerts');
  const a = express(); a.use(express.json()); a.use('/alerts', router); return a;
}

describe('alerts are per user', () => {
  it('a user cannot list or delete another user\'s alert', async () => {
    const a = await app();
    const made = await request(a).post('/alerts').set('x-user', 'alice').send({ symbol: 'CELO', type: 'price' });
    expect(made.status).toBe(200);
    const id = made.body.data?.id ?? made.body.id;
    expect(id).toBeTruthy();

    const bobList = await request(a).get('/alerts').set('x-user', 'bob');
    expect(JSON.stringify(bobList.body)).not.toContain(id);

    expect((await request(a).delete(`/alerts/${id}`).set('x-user', 'bob')).status).toBe(404);
    const aliceList = await request(a).get('/alerts').set('x-user', 'alice');
    expect(JSON.stringify(aliceList.body)).toContain(id);

    expect((await request(a).delete(`/alerts/${id}`).set('x-user', 'alice')).status).toBe(200);
  });

  it('rejects anonymous callers', async () => {
    const a = await app();
    expect((await request(a).get('/alerts')).status).toBe(401);
    expect((await request(a).post('/alerts').send({ symbol: 'CELO', type: 'price' })).status).toBe(401);
  });
});

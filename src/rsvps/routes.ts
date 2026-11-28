import { Router, type RequestHandler } from 'express';
import type { Kysely } from 'kysely';
import type { Database } from '../db/types.js';
import { forbidden } from '../errors.js';
import { getById } from '../events/service.js';
import { IdParam } from '../zod.js';
import { ListRsvpsQuery, PageQuery, toRsvpResponse } from './schemas.js';
import { cancel, listForEvent, listMine, rsvp } from './service.js';

export function createRsvpsRouter({ db, auth }: { db: Kysely<Database>; auth: RequestHandler }) {
  const router = Router();

  router.post('/events/:id/rsvps', auth, async (req, res) => {
    const { id } = IdParam.parse(req.params);
    const result = await rsvp(db, id, req.user!.id);
    res.status(result.created ? 201 : 200).json(toRsvpResponse(result.rsvp));
  });

  router.delete('/events/:id/rsvps/me', auth, async (req, res) => {
    const { id } = IdParam.parse(req.params);
    res.json(toRsvpResponse(await cancel(db, id, req.user!.id)));
  });

  router.get('/events/:id/rsvps', auth, async (req, res) => {
    const { id } = IdParam.parse(req.params);
    const q = ListRsvpsQuery.parse(req.query);
    const event = await getById(db, id);
    if (event.organizer_id !== req.user!.id) throw forbidden();
    const { rows, total } = await listForEvent(db, id, q);
    res.json({
      data: rows.map((r) => ({ ...toRsvpResponse(r), user: { id: r.user_id, name: r.user_name } })),
      page: q.page,
      pageSize: q.pageSize,
      total,
    });
  });

  router.get('/me/rsvps', auth, async (req, res) => {
    const q = PageQuery.parse(req.query);
    const { rows, total } = await listMine(db, req.user!.id, q);
    res.json({
      data: rows.map((r) => ({
        ...toRsvpResponse(r),
        event: { id: r.event_id, title: r.event_title, startsAt: r.event_starts_at.toISOString() },
      })),
      page: q.page,
      pageSize: q.pageSize,
      total,
    });
  });

  return router;
}

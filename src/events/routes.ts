import { Router, type RequestHandler } from 'express';
import type { Kysely } from 'kysely';
import type { Database } from '../db/types.js';
import { IdParam } from '../zod.js';
import {
  CreateEventBody,
  ListEventsQuery,
  toEventDetailResponse,
  toEventResponse,
  UpdateEventBody,
} from './schemas.js';
import { create, getById, getSeatCounts, list, update } from './service.js';

export function createEventsRouter({ db, auth }: { db: Kysely<Database>; auth: RequestHandler }) {
  const router = Router();

  router.post('/events', auth, async (req, res) => {
    const event = await create(db, req.user!.id, CreateEventBody.parse(req.body));
    res.status(201).json(toEventResponse(event));
  });

  router.get('/events', async (req, res) => {
    const q = ListEventsQuery.parse(req.query);
    const { rows, total } = await list(db, q);
    res.json({ data: rows.map(toEventResponse), page: q.page, pageSize: q.pageSize, total });
  });

  router.get('/events/:id', async (req, res) => {
    const { id } = IdParam.parse(req.params);
    const event = await getById(db, id);
    res.json(toEventDetailResponse(event, await getSeatCounts(db, id)));
  });

  router.patch('/events/:id', auth, async (req, res) => {
    const { id } = IdParam.parse(req.params);
    const event = await update(db, id, req.user!.id, UpdateEventBody.parse(req.body));
    res.json(toEventDetailResponse(event, await getSeatCounts(db, id)));
  });

  return router;
}

import express from 'express';
import { auth } from '../middleware/auth.js';
import { rbac } from '../middleware/rbac.js';
import { clientHandlers, projectHandlers, activityHandlers } from '../controllers/masterDataController.js';

const build = ({ list, create, update }) => {
  const router = express.Router();
  // Anyone signed in can read the active items; only administrators create or change them.
  router.get('/', auth, list);
  router.post('/', auth, rbac(['admin']), create);
  router.patch('/:id', auth, rbac(['admin']), update);
  return router;
};

export const clientRoutes = build(clientHandlers);
export const projectRoutes = build(projectHandlers);
export const activityRoutes = build(activityHandlers);

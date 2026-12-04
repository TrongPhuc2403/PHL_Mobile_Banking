import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole } from '../middleware/authMiddleware';
import * as cardService from '../services/cardService';

const router = Router();
router.use(requireAuth, requireRole('CUSTOMER'));

router.get('/', async (req, res, next) => {
  try {
    const data = await cardService.listCustomerCards(req.user!.profileId);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const body = z
      .object({
        accountNumber: z.string().min(6).max(30),
        cardNetwork: z.enum(['VISA', 'MASTERCARD']).default('VISA'),
        cardHolderName: z.string().min(2).max(120).optional(),
      })
      .parse(req.body);
    const data = await cardService.issueVirtualCard({
      customerId: req.user!.profileId,
      ...body,
    });
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.patch('/:cardId/status', async (req, res, next) => {
  try {
    const cardId = z.coerce.number().int().positive().parse(req.params.cardId);
    const body = z.object({ status: z.enum(['ACTIVE', 'LOCKED']) }).parse(req.body);
    const data = await cardService.updateCardStatus(req.user!.profileId, cardId, body.status);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

export default router;

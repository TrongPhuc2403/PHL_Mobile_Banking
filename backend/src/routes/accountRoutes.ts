import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole } from '../middleware/authMiddleware';
import * as accountService from '../services/accountService';

const router = Router();

router.use(requireAuth, requireRole('CUSTOMER'));

router.get('/', async (req, res, next) => {
  try {
    const data = await accountService.getCustomerAccounts(req.user!.profileId);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.get('/lookup/:accountNumber', async (req, res, next) => {
  try {
    const data = await accountService.getAccountByNumber(req.params.accountNumber);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.get('/savings', async (req, res, next) => {
  try {
    const data = await accountService.getSavingsSummary(req.user!.profileId);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.get('/mortgages', async (req, res, next) => {
  try {
    const data = await accountService.getMortgageSchedules(req.user!.profileId);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.post('/savings', async (req, res, next) => {
  try {
    const body = z
      .object({
        termMonths: z.number().int(),
        initialDeposit: z.number().int().positive(),
        productType: z.string().max(100).optional(),
      })
      .parse(req.body);
    const data = await accountService.openCustomerSavingsAccount(req.user!.profileId, body);
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.post('/mortgages', async (req, res, next) => {
  try {
    const body = z
      .object({
        loanAmount: z.number().int().positive(),
        termMonths: z.number().int(),
        collateralInfo: z.string().min(3).max(255),
        settleExistingLoan: z.boolean().optional(),
      })
      .parse(req.body);
    const data = await accountService.openCustomerMortgageLoan(req.user!.profileId, body);
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.get('/history', async (req, res, next) => {
  try {
    const accountId = req.query.accountId ? Number(req.query.accountId) : undefined;
    const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : undefined;
    const rawOffset = req.query.offset !== undefined ? Number(req.query.offset) : undefined;
    const result = await accountService.getAccountHistory(req.user!.profileId, accountId, {
      limit: rawLimit !== undefined && Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : undefined,
      offset:
        rawOffset !== undefined && Number.isFinite(rawOffset) ? Math.trunc(rawOffset) : undefined,
    });
    res.json({ success: true, ...result });
  } catch (err) {
    next(err);
  }
});

export default router;

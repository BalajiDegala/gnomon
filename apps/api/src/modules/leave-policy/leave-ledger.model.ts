import type { CreditedLeaveType, LeaveLedgerKind } from '@gnomon/shared';
import { model, Schema, Types } from 'mongoose';

/**
 * One change to a leave balance. A year's balance is the configured balance
 * (LeaveBalance: HRMS import or manual) plus the sum of that year's entries.
 * `dedupeKey` makes every automatic credit idempotent (e.g. one monthly credit
 * per person, type and month).
 */
export interface LeaveLedgerEntryDocument {
  _id: Types.ObjectId;
  employeeId: Types.ObjectId;
  leaveType: CreditedLeaveType;
  year: number;
  days: number;
  kind: LeaveLedgerKind;
  reason: string;
  dedupeKey: string;
  /** Comp off: the day worked, and when the grant expires. */
  workedDate: string | null;
  expiresOn: string | null;
  /** Set once an expiring grant has been processed. */
  expiryProcessedAt: Date | null;
  createdByUserId: Types.ObjectId | null;
  createdByName: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const leaveLedgerEntrySchema = new Schema<LeaveLedgerEntryDocument>(
  {
    employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true },
    leaveType: { type: String, enum: ['casual', 'earned', 'comp_off'], required: true },
    year: { type: Number, required: true, min: 2000, max: 2200 },
    days: { type: Number, required: true, min: -400, max: 400 },
    kind: {
      type: String,
      enum: [
        'monthly_credit',
        'bulk_credit',
        'comp_off_grant',
        'comp_off_expiry',
        'carry_forward',
        'year_end_lapse',
        'balance_import',
        'balance_adjustment',
      ],
      required: true,
    },
    reason: { type: String, default: '', trim: true, maxlength: 300 },
    dedupeKey: { type: String, required: true, unique: true },
    workedDate: { type: String, default: null },
    expiresOn: { type: String, default: null },
    expiryProcessedAt: { type: Date, default: null },
    createdByUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    createdByName: { type: String, default: null },
  },
  { timestamps: true },
);

leaveLedgerEntrySchema.index({ employeeId: 1, year: 1, leaveType: 1 });
leaveLedgerEntrySchema.index({ year: 1, leaveType: 1 });
leaveLedgerEntrySchema.index(
  { expiresOn: 1 },
  { partialFilterExpression: { expiryProcessedAt: null, leaveType: 'comp_off' } },
);
leaveLedgerEntrySchema.index({ createdAt: -1 });

export const LeaveLedgerEntry = model<LeaveLedgerEntryDocument>(
  'LeaveLedgerEntry',
  leaveLedgerEntrySchema,
);

export const newLedgerId = () => new Types.ObjectId();

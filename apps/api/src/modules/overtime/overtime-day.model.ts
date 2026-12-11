import type { CarryForwardStatus, OvertimeStatus } from '@gnomon/shared';
import { model, Schema, type Types } from 'mongoose';

export interface OvertimeDecisionDocument {
  /** 1 or 2 for an approver step, 0 for an admin action or automatic grant. */
  step: 0 | 1 | 2;
  decision: 'approved' | 'rejected' | 'granted' | 'adjusted';
  actorUserId: Types.ObjectId | null;
  actorEmployeeId: Types.ObjectId | null;
  actorDisplayName: string;
  comment: string;
  days: number | null;
  decidedAt: Date;
}

/**
 * One long day for one person: what the steps give, what carries to the next
 * day, and where the comp off request stands. Worked figures are refreshed from
 * the daily timecard; the request and decisions are never overwritten by that.
 */
export interface OvertimeDayDocument {
  _id: Types.ObjectId;
  employeeId: Types.ObjectId;
  workDate: string;
  dayKind: 'working' | 'day_off' | 'holiday';
  workedMinutes: number;
  normalMinutes: number;
  extraMinutes: number;
  earnedDays: number;
  continuous: boolean;
  carryMinutes: number;
  carryDate: string;
  carryStatus: CarryForwardStatus;
  carryUseMinutes: number;
  nextDayMinutes: number | null;
  carryRegularisationId: Types.ObjectId | null;
  status: OvertimeStatus;
  requestedDays: number | null;
  grantedDays: number | null;
  autoGranted: boolean;
  approvalSteps: 1 | 2;
  currentStep: 1 | 2 | 3;
  approver1EmployeeId: Types.ObjectId | null;
  approver2EmployeeIds: Types.ObjectId[];
  reason: string;
  decisions: OvertimeDecisionDocument[];
  requestedAt: Date | null;
  decidedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const decisionSchema = new Schema<OvertimeDecisionDocument>(
  {
    step: { type: Number, enum: [0, 1, 2], required: true },
    decision: {
      type: String,
      enum: ['approved', 'rejected', 'granted', 'adjusted'],
      required: true,
    },
    actorUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    actorEmployeeId: { type: Schema.Types.ObjectId, ref: 'Employee', default: null },
    actorDisplayName: { type: String, required: true },
    comment: { type: String, default: '', maxlength: 1_000 },
    days: { type: Number, default: null },
    decidedAt: { type: Date, required: true },
  },
  { _id: false },
);

const overtimeDaySchema = new Schema<OvertimeDayDocument>(
  {
    employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true },
    workDate: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    dayKind: { type: String, enum: ['working', 'day_off', 'holiday'], required: true },
    workedMinutes: { type: Number, required: true, min: 0 },
    normalMinutes: { type: Number, required: true, min: 0 },
    extraMinutes: { type: Number, required: true, min: 0 },
    earnedDays: { type: Number, required: true, min: 0 },
    continuous: { type: Boolean, required: true, default: false },
    carryMinutes: { type: Number, required: true, min: 0, default: 0 },
    carryDate: { type: String, required: true },
    carryStatus: {
      type: String,
      enum: ['none', 'waiting', 'available', 'requested', 'approved', 'rejected', 'dropped'],
      required: true,
      default: 'none',
    },
    carryUseMinutes: { type: Number, required: true, min: 0, default: 0 },
    nextDayMinutes: { type: Number, default: null },
    carryRegularisationId: {
      type: Schema.Types.ObjectId,
      ref: 'RegularisationRequest',
      default: null,
    },
    status: {
      type: String,
      enum: ['not_requested', 'applied', 'approved', 'rejected', 'granted_by_admin'],
      required: true,
      default: 'not_requested',
    },
    requestedDays: { type: Number, default: null },
    grantedDays: { type: Number, default: null },
    autoGranted: { type: Boolean, default: false },
    approvalSteps: { type: Number, enum: [1, 2], required: true, default: 1 },
    currentStep: { type: Number, enum: [1, 2, 3], required: true, default: 1 },
    approver1EmployeeId: { type: Schema.Types.ObjectId, ref: 'Employee', default: null },
    approver2EmployeeIds: [{ type: Schema.Types.ObjectId, ref: 'Employee' }],
    reason: { type: String, default: '', maxlength: 300 },
    decisions: { type: [decisionSchema], default: [] },
    requestedAt: { type: Date, default: null },
    decidedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

overtimeDaySchema.index({ employeeId: 1, workDate: 1 }, { unique: true });
overtimeDaySchema.index({ workDate: 1, status: 1 });
overtimeDaySchema.index({ status: 1, approver1EmployeeId: 1 });
overtimeDaySchema.index({ status: 1, approver2EmployeeIds: 1 });

export const OvertimeDay = model<OvertimeDayDocument>('OvertimeDay', overtimeDaySchema);

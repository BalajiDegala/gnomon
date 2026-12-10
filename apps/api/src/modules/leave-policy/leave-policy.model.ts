import type { LeavePolicySettings, LeaveType } from '@gnomon/shared';
import { model, Schema, type Types } from 'mongoose';

export interface LeavePolicySettingsDocument extends LeavePolicySettings {
  _id: Types.ObjectId;
  key: 'leave_policy';
  updatedByUserId: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const leaveTypes: LeaveType[] = ['casual', 'earned', 'comp_off', 'unpaid'];

const groupSchema = new Schema(
  {
    monthlyCasualDays: { type: Number, required: true, min: 0, max: 5 },
    monthlyEarnedDays: { type: Number, required: true, min: 0, max: 5 },
    allowedLeaveTypes: [{ type: String, enum: leaveTypes, required: true }],
  },
  { _id: false },
);

const leavePolicySettingsSchema = new Schema<LeavePolicySettingsDocument>(
  {
    key: { type: String, enum: ['leave_policy'], default: 'leave_policy', unique: true },
    employmentTypes: {
      permanent: { type: groupSchema, required: true },
      contract: { type: groupSchema, required: true },
    },
    probationBlocksEarned: { type: Boolean, required: true },
    creditEarnedDuringProbation: { type: Boolean, required: true },
    monthlyCreditsEnabled: { type: Boolean, required: true },
    monthlyCreditsFrom: { type: String, default: null },
    casualYearEnd: { type: String, enum: ['lapse', 'carry'], required: true },
    earnedCarryForwardCap: { type: Number, default: null, min: 0 },
    compOffExpiryDays: { type: Number, required: true, min: 1, max: 365 },
    /** Leave Policy v3.0 rules; validated by LeaveRuleSettingsSchema before saving. */
    rules: { type: Schema.Types.Mixed, default: null },
    updatedByUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

export const LeavePolicySettingsModel = model<LeavePolicySettingsDocument>(
  'LeavePolicySettings',
  leavePolicySettingsSchema,
);

import { model, Schema, type Types } from 'mongoose';

export interface OvertimeSettingsDocument {
  _id: Types.ObjectId;
  /** Singleton key; there is exactly one overtime configuration. */
  key: 'overtime';
  normalDayHours: 8 | 9;
  steps: Array<{ extraHours: number; days: number }>;
  carryForwardEnabled: boolean;
  carryForwardMinHours: number;
  requireApproval: boolean;
  adminCanGrantWithoutRequest: boolean;
  adminCanChangeAmount: boolean;
  autoGrant: boolean;
  updatedByUserId: Types.ObjectId | null;
  updatedByName: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const overtimeSettingsSchema = new Schema<OvertimeSettingsDocument>(
  {
    key: { type: String, enum: ['overtime'], required: true, default: 'overtime', unique: true },
    normalDayHours: { type: Number, enum: [8, 9], required: true },
    steps: {
      type: [
        new Schema(
          {
            extraHours: { type: Number, required: true, min: 0.25, max: 23 },
            days: { type: Number, required: true, min: 0.5, max: 5 },
          },
          { _id: false },
        ),
      ],
      required: true,
    },
    carryForwardEnabled: { type: Boolean, required: true },
    carryForwardMinHours: { type: Number, required: true, min: 1, max: 24 },
    requireApproval: { type: Boolean, required: true },
    adminCanGrantWithoutRequest: { type: Boolean, required: true },
    adminCanChangeAmount: { type: Boolean, required: true },
    autoGrant: { type: Boolean, required: true },
    updatedByUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    updatedByName: { type: String, default: null },
  },
  { timestamps: true },
);

export const OvertimeSettingsModel = model<OvertimeSettingsDocument>(
  'OvertimeSettings',
  overtimeSettingsSchema,
);

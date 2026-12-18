import { model, Schema, type Types } from 'mongoose';

export interface AttendanceSourcePeriodDocument {
  /** First workday (YYYY-MM-DD) these sources apply to. */
  from: string;
  biometric: boolean;
  accessCard: boolean;
  changedAt: Date;
  changedByUserId: Types.ObjectId | null;
  changedByName: string | null;
}

export interface AttendanceSourceSettingsDocument {
  _id: Types.ObjectId;
  /** Singleton key. */
  key: 'attendance-sources';
  /** Oldest first. A change applies from the day it is made, so past days keep their rule. */
  periods: AttendanceSourcePeriodDocument[];
  createdAt: Date;
  updatedAt: Date;
}

const periodSchema = new Schema<AttendanceSourcePeriodDocument>(
  {
    from: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    biometric: { type: Boolean, required: true },
    accessCard: { type: Boolean, required: true },
    changedAt: { type: Date, required: true },
    changedByUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    changedByName: { type: String, default: null },
  },
  { _id: false },
);

const settingsSchema = new Schema<AttendanceSourceSettingsDocument>(
  {
    key: {
      type: String,
      enum: ['attendance-sources'],
      required: true,
      default: 'attendance-sources',
      unique: true,
    },
    periods: { type: [periodSchema], default: [] },
  },
  { timestamps: true },
);

export const AttendanceSourceSettings = model<AttendanceSourceSettingsDocument>(
  'AttendanceSourceSettings',
  settingsSchema,
);

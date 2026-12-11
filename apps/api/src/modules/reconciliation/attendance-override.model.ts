import { model, Schema, Types, type HydratedDocument } from 'mongoose';

/**
 * An HR correction of one person's day: present, half day or LOP, with a
 * reason. Reconciliation applies the active one last, so it survives new
 * punches and re-calculation. Clearing it keeps the record (active: false) as
 * history, with who cleared it and why.
 */
export interface AttendanceOverrideDocument {
  _id: Types.ObjectId;
  employeeId: Types.ObjectId;
  workDate: string;
  status: 'present' | 'half_day' | 'absent';
  reason: string;
  byUserId: Types.ObjectId;
  byName: string;
  active: boolean;
  clearedReason: string | null;
  clearedByName: string | null;
  clearedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type AttendanceOverrideRecord = HydratedDocument<AttendanceOverrideDocument>;

const attendanceOverrideSchema = new Schema<AttendanceOverrideDocument>(
  {
    employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true },
    workDate: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    status: { type: String, enum: ['present', 'half_day', 'absent'], required: true },
    reason: { type: String, required: true, trim: true, maxlength: 300 },
    byUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    byName: { type: String, required: true, trim: true },
    active: { type: Boolean, required: true, default: true },
    clearedReason: { type: String, default: null, trim: true, maxlength: 300 },
    clearedByName: { type: String, default: null, trim: true },
    clearedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

attendanceOverrideSchema.index({ employeeId: 1, workDate: 1, createdAt: -1 });
attendanceOverrideSchema.index(
  { employeeId: 1, workDate: 1 },
  { unique: true, partialFilterExpression: { active: true }, name: 'one_active_override' },
);

export const AttendanceOverride = model<AttendanceOverrideDocument>(
  'AttendanceOverride',
  attendanceOverrideSchema,
);

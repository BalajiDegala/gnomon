import { model, Schema, Types, type HydratedDocument } from 'mongoose';

export interface EmployeeDocument {
  _id: Types.ObjectId;
  employeeCode: string;
  firstName: string;
  lastName: string;
  email: string;
  timezone: string;
  reportingManagerId: Types.ObjectId | null;
  departmentId: Types.ObjectId | null;
  locationId: Types.ObjectId | null;
  attendanceIdentity?: {
    source: 'door_workbook';
    personnelId: string;
    cardNumber: string | null;
    departmentName: string | null;
    lastSeenAt: Date;
  } | null;
  profileSource: 'users_csv' | 'door_workbook' | 'biometric_csv' | 'manual' | 'system' | 'ldap';
  biometricProfile?: {
    fullName: string;
    departmentName: string | null;
    designation: string | null;
    companyName: string | null;
    importedAt: Date;
  } | null;
  hrProfile?: {
    source: 'users_csv';
    userId: string;
    mailId: string;
    fullName: string;
    designation: string;
    departmentName: string;
    leaveApprover1Name: string | null;
    leaveApprover2Name: string | null;
    approver1EmployeeId: Types.ObjectId | null;
    approver2EmployeeId: Types.ObjectId | null;
    emailTriggers: string[];
    importedAt: Date;
  } | null;
  status: 'active' | 'inactive';
  /** YYYY-MM-DD the person was last set Inactive; null while active. */
  deactivatedOn?: string | null;
  /**
   * "Count attendance (LOP)": only people with this on get a daily attendance
   * row (LOP until evidence arrives), and only from `from`. Unset on records
   * created before the setting existed; ensureAttendanceCounting fills it in.
   */
  attendanceCounting?: {
    counted: boolean;
    from: string | null;
    changedAt: Date | null;
    changedByUserId: Types.ObjectId | null;
  } | null;
  /** How availability is shown to colleagues; see the availability module. */
  availabilityMode?: 'auto' | 'busy' | 'available';
  /** Drives leave policy; contract staff follow a different policy. */
  employmentType?: 'permanent' | 'contract';
  /** YYYY-MM-DD; monthly leave credits start from the month after joining. */
  joiningDate?: string | null;
  probationStatus?: 'on_probation' | 'confirmed';
  /** YYYY-MM-DD; probation is confirmed automatically on this date. */
  probationEndDate?: string | null;
  /**
   * Where this person's leave approvers come from. Unset or `department`: the
   * department's approvers (Departments & approvers). `users_csv` / `manual`:
   * the approvers stored here. `locked` ("Keep as it is") stops users.csv
   * imports from changing them.
   */
  approverSetup?: {
    source: 'department' | 'users_csv' | 'manual';
    approver1EmployeeId: Types.ObjectId | null;
    approver2EmployeeIds: Types.ObjectId[];
    locked: boolean;
    updatedAt: Date | null;
    updatedByUserId: Types.ObjectId | null;
  } | null;
  createdAt: Date;
  updatedAt: Date;
}

export type EmployeeRecord = HydratedDocument<EmployeeDocument>;

const attendanceIdentitySchema = new Schema(
  {
    source: { type: String, enum: ['door_workbook'], required: true },
    personnelId: { type: String, required: true, trim: true },
    cardNumber: { type: String, default: null, trim: true },
    departmentName: { type: String, default: null, trim: true },
    lastSeenAt: { type: Date, required: true },
  },
  { _id: false },
);

const hrProfileSchema = new Schema(
  {
    source: { type: String, enum: ['users_csv'], required: true },
    userId: { type: String, required: true, trim: true, lowercase: true },
    mailId: { type: String, required: true, trim: true, lowercase: true },
    fullName: { type: String, required: true, trim: true },
    // Manually created people may have no designation yet.
    designation: { type: String, default: '', trim: true },
    // Empty until known, e.g. a directory (AD) account with no department set.
    departmentName: { type: String, default: '', trim: true },
    leaveApprover1Name: { type: String, default: null, trim: true },
    leaveApprover2Name: { type: String, default: null, trim: true },
    approver1EmployeeId: { type: Schema.Types.ObjectId, ref: 'Employee', default: null },
    approver2EmployeeId: { type: Schema.Types.ObjectId, ref: 'Employee', default: null },
    emailTriggers: [{ type: String, required: true, trim: true, lowercase: true }],
    importedAt: { type: Date, required: true },
  },
  { _id: false },
);

const employeeSchema = new Schema<EmployeeDocument>(
  {
    employeeCode: { type: String, required: true, unique: true, uppercase: true, trim: true },
    firstName: { type: String, required: true, trim: true },
    lastName: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    timezone: { type: String, required: true, default: 'Asia/Kolkata' },
    reportingManagerId: { type: Schema.Types.ObjectId, ref: 'Employee', default: null },
    departmentId: { type: Schema.Types.ObjectId, ref: 'Department', default: null },
    locationId: { type: Schema.Types.ObjectId, ref: 'Location', default: null },
    attendanceIdentity: {
      type: attendanceIdentitySchema,
      default: null,
    },
    profileSource: {
      type: String,
      enum: ['users_csv', 'door_workbook', 'biometric_csv', 'manual', 'system', 'ldap'],
      required: true,
      default: 'manual',
    },
    hrProfile: { type: hrProfileSchema, default: null },
    biometricProfile: {
      type: new Schema(
        {
          fullName: { type: String, required: true, trim: true },
          departmentName: { type: String, default: null, trim: true },
          designation: { type: String, default: null, trim: true },
          companyName: { type: String, default: null, trim: true },
          importedAt: { type: Date, required: true },
        },
        { _id: false },
      ),
      default: null,
    },
    status: { type: String, enum: ['active', 'inactive'], default: 'active', required: true },
    deactivatedOn: { type: String, default: null, match: /^\d{4}-\d{2}-\d{2}$/ },
    attendanceCounting: {
      type: new Schema(
        {
          counted: { type: Boolean, required: true, default: false },
          from: { type: String, default: null, match: /^\d{4}-\d{2}-\d{2}$/ },
          changedAt: { type: Date, default: null },
          changedByUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    availabilityMode: {
      type: String,
      enum: ['auto', 'busy', 'available'],
      default: 'auto',
    },
    employmentType: { type: String, enum: ['permanent', 'contract'], default: 'permanent' },
    joiningDate: { type: String, default: null, match: /^\d{4}-\d{2}-\d{2}$/ },
    probationStatus: {
      type: String,
      enum: ['on_probation', 'confirmed'],
      default: 'confirmed',
    },
    probationEndDate: { type: String, default: null, match: /^\d{4}-\d{2}-\d{2}$/ },
    approverSetup: {
      type: new Schema(
        {
          source: {
            type: String,
            enum: ['department', 'users_csv', 'manual'],
            required: true,
            default: 'department',
          },
          approver1EmployeeId: { type: Schema.Types.ObjectId, ref: 'Employee', default: null },
          approver2EmployeeIds: [{ type: Schema.Types.ObjectId, ref: 'Employee' }],
          locked: { type: Boolean, required: true, default: false },
          updatedAt: { type: Date, default: null },
          updatedByUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
        },
        { _id: false },
      ),
      default: null,
    },
  },
  { timestamps: true },
);

employeeSchema.index({ reportingManagerId: 1, status: 1 });
employeeSchema.index({ status: 1, 'attendanceCounting.counted': 1 });
employeeSchema.index({ 'hrProfile.userId': 1 }, { sparse: true });
employeeSchema.index({ 'hrProfile.departmentName': 1, status: 1 });
employeeSchema.index({ 'attendanceIdentity.personnelId': 1 }, { unique: true, sparse: true });

export const Employee = model<EmployeeDocument>('Employee', employeeSchema);

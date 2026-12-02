import { model, Schema } from 'mongoose';

const employeeAuditEventSchema = new Schema(
  {
    employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true },
    // Null for automatic changes (directory sync, probation ending).
    actorUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    action: { type: String, enum: ['created', 'updated', 'deleted'], required: true },
    changes: { type: Schema.Types.Mixed, required: true },
  },
  { timestamps: true, immutable: true },
);

employeeAuditEventSchema.index({ employeeId: 1, createdAt: -1 });
employeeAuditEventSchema.index({ actorUserId: 1, createdAt: -1 });

export const EmployeeAuditEvent = model('EmployeeAuditEvent', employeeAuditEventSchema);

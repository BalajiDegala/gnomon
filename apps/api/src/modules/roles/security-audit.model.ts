import { model, Schema } from 'mongoose';

const securityAuditEventSchema = new Schema(
  {
    actorUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    /** Unset for changes to roles and rules, which affect many people. */
    targetUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    action: {
      type: String,
      enum: [
        'account_provisioned',
        'account_updated',
        'role_assigned',
        'role_revoked',
        'role_created',
        'role_updated',
        'role_reset',
        'role_deleted',
        'rule_created',
        'rule_updated',
        'rule_deleted',
      ],
      required: true,
    },
    details: { type: Schema.Types.Mixed, required: true },
  },
  { timestamps: true, immutable: true },
);

securityAuditEventSchema.index({ targetUserId: 1, createdAt: -1 });
securityAuditEventSchema.index({ actorUserId: 1, createdAt: -1 });

export const SecurityAuditEvent = model('SecurityAuditEvent', securityAuditEventSchema);

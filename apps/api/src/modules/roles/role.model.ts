import {
  accessAttributes,
  permissionCodes,
  scopeTypes,
  type AccessCondition,
  type PermissionCode,
  type ScopeType,
} from '@gnomon/shared';
import { model, Schema, Types } from 'mongoose';

export interface RoleDocument {
  _id: Types.ObjectId;
  /** A system role code (EMPLOYEE, HR...) or a custom role's own code. */
  code: string;
  name: string;
  description?: string;
  permissions: PermissionCode[];
  isSystem: boolean;
  /** A system role whose permissions an administrator changed (kept on upgrades). */
  customised?: boolean;
}

const roleSchema = new Schema<RoleDocument>(
  {
    code: { type: String, required: true, unique: true, match: /^[A-Z][A-Z0-9_]{1,39}$/ },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: '', trim: true, maxlength: 300 },
    permissions: [{ type: String, enum: permissionCodes, required: true }],
    isSystem: { type: Boolean, required: true, default: true },
    customised: { type: Boolean, default: false },
  },
  { timestamps: true },
);

export const Role = model<RoleDocument>('Role', roleSchema);

export const accessConditionSchema = new Schema<AccessCondition>(
  {
    attribute: { type: String, enum: accessAttributes, required: true },
    values: [{ type: String, required: true }],
  },
  { _id: false },
);

export interface RoleAssignmentDocument {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  roleId: Types.ObjectId;
  scopeType: ScopeType;
  scopeIds: Types.ObjectId[];
  /** For scope `attributes`: the people the role applies to. */
  conditions?: AccessCondition[];
  validFrom: Date;
  validUntil: Date | null;
  grantedBy: Types.ObjectId | null;
}

const roleAssignmentSchema = new Schema<RoleAssignmentDocument>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    roleId: { type: Schema.Types.ObjectId, ref: 'Role', required: true },
    scopeType: { type: String, enum: scopeTypes, required: true },
    scopeIds: [{ type: Schema.Types.ObjectId }],
    conditions: { type: [accessConditionSchema], default: [] },
    validFrom: { type: Date, required: true, default: Date.now },
    validUntil: { type: Date, default: null },
    grantedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

roleAssignmentSchema.index({ userId: 1, roleId: 1, scopeType: 1 });
roleAssignmentSchema.index({ userId: 1, validFrom: 1, validUntil: 1 });

export const RoleAssignment = model<RoleAssignmentDocument>('RoleAssignment', roleAssignmentSchema);

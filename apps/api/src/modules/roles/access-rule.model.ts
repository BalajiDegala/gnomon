import {
  accessRuleScopes,
  builtInAccessRules,
  type AccessCondition,
  type AccessRuleScope,
  type BuiltInAccessRule,
} from '@gnomon/shared';
import { model, Schema, type Types } from 'mongoose';

import { accessConditionSchema } from './role.model.js';

/**
 * Gives a role automatically to everyone matching `appliesTo`, over the people
 * described by `scope`. Worked out at every sign-in/request, so it always
 * follows the current departments, approvers and people.
 */
export interface AccessRuleDocument {
  _id: Types.ObjectId;
  /** Set for the built-in rules, whose matching is fixed in code. */
  builtIn: BuiltInAccessRule | null;
  name: string;
  description: string;
  enabled: boolean;
  roleId: Types.ObjectId;
  appliesTo: AccessCondition[];
  scope: AccessRuleScope;
  scopeConditions: AccessCondition[];
  updatedBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const accessRuleSchema = new Schema<AccessRuleDocument>(
  {
    builtIn: { type: String, enum: [...builtInAccessRules, null], default: null },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, default: '', trim: true, maxlength: 300 },
    enabled: { type: Boolean, required: true, default: true },
    roleId: { type: Schema.Types.ObjectId, ref: 'Role', required: true },
    appliesTo: { type: [accessConditionSchema], default: [] },
    scope: { type: String, enum: accessRuleScopes, required: true },
    scopeConditions: { type: [accessConditionSchema], default: [] },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);
accessRuleSchema.index(
  { builtIn: 1 },
  { unique: true, partialFilterExpression: { builtIn: { $type: 'string' } } },
);

export const AccessRule = model<AccessRuleDocument>('AccessRule', accessRuleSchema);

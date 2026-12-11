import { z } from 'zod';

import {
  AccessConditionSchema,
  AnyRoleCodeSchema,
  PermissionCodeSchema,
  ScopeTypeSchema,
} from './authorization.js';

const ObjectIdStringSchema = z.string().regex(/^[a-f\d]{24}$/i, 'A valid identifier is required');

// ---------------------------------------------------------------------------
// Roles

export const AccessRoleDtoSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  description: z.string(),
  permissions: z.array(PermissionCodeSchema),
  isSystem: z.boolean(),
  /** A system role whose permissions were changed from the defaults. */
  customised: z.boolean(),
  /** People given this role directly (Access & roles). */
  assignedCount: z.number().int().nonnegative(),
  /** Automatic rules that give this role. */
  ruleCount: z.number().int().nonnegative(),
});
export type AccessRoleDto = z.infer<typeof AccessRoleDtoSchema>;

export const SaveAccessRoleRequestSchema = z.object({
  /** Only when creating a custom role; system role codes never change. */
  code: AnyRoleCodeSchema.optional(),
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(300).default(''),
  permissions: z.array(PermissionCodeSchema).max(100),
});
export type SaveAccessRoleRequest = z.infer<typeof SaveAccessRoleRequestSchema>;

// ---------------------------------------------------------------------------
// Automatic rules

/**
 * Over whom a rule's role applies:
 * - self: only the person themself;
 * - company: everyone;
 * - own_department: everyone in the person's own department;
 * - direct_reports: the people who report to the person;
 * - attributes: people matching `conditions`.
 */
export const accessRuleScopes = [
  'self',
  'company',
  'own_department',
  'direct_reports',
  'attributes',
] as const;
export const AccessRuleScopeSchema = z.enum(accessRuleScopes);
export type AccessRuleScope = z.infer<typeof AccessRuleScopeSchema>;

/** Built-in rules: their matching is fixed, they can only be switched on or off. */
export const builtInAccessRules = [
  'everyone_employee',
  'approver1_manager',
  'approver2_leave',
] as const;
export type BuiltInAccessRule = (typeof builtInAccessRules)[number];

export const AccessRuleDtoSchema = z.object({
  id: z.string(),
  builtIn: z.enum(builtInAccessRules).nullable(),
  name: z.string(),
  description: z.string(),
  enabled: z.boolean(),
  roleCode: z.string(),
  roleName: z.string(),
  /** Who receives the role: people matching all of these (empty = everyone). */
  appliesTo: z.array(AccessConditionSchema),
  scope: AccessRuleScopeSchema,
  scopeConditions: z.array(AccessConditionSchema),
  /** People with an account the rule gives the role to right now. */
  matchedCount: z.number().int().nonnegative(),
  updatedAt: z.string().datetime().nullable(),
});
export type AccessRuleDto = z.infer<typeof AccessRuleDtoSchema>;

export const SaveAccessRuleRequestSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().max(300).default(''),
    enabled: z.boolean().default(true),
    roleCode: AnyRoleCodeSchema,
    appliesTo: z.array(AccessConditionSchema).max(10).default([]),
    scope: AccessRuleScopeSchema,
    scopeConditions: z.array(AccessConditionSchema).max(10).default([]),
  })
  .refine((value) => value.scope !== 'attributes' || value.scopeConditions.length > 0, {
    message: 'Choose which people the role applies to',
    path: ['scopeConditions'],
  });
export type SaveAccessRuleRequest = z.infer<typeof SaveAccessRuleRequestSchema>;

export const ToggleAccessRuleRequestSchema = z.object({ enabled: z.boolean() });

export const PreviewAccessRuleResponseSchema = z.object({
  matchedCount: z.number().int().nonnegative(),
  sample: z.array(z.object({ employeeCode: z.string(), name: z.string() })),
});
export type PreviewAccessRuleResponse = z.infer<typeof PreviewAccessRuleResponseSchema>;

// ---------------------------------------------------------------------------
// Catalog of values for the condition builder

export const AccessOptionSchema = z.object({ value: z.string(), label: z.string() });
export type AccessOption = z.infer<typeof AccessOptionSchema>;

export const AccessCatalogDtoSchema = z.object({
  roles: z.array(AccessRoleDtoSchema),
  rules: z.array(AccessRuleDtoSchema),
  /** Values each attribute can take, from the people in Gnomon. */
  attributeOptions: z.record(z.string(), z.array(AccessOptionSchema)),
});
export type AccessCatalogDto = z.infer<typeof AccessCatalogDtoSchema>;

// ---------------------------------------------------------------------------
// What can a person do / who can do something

export const AccessGrantExplanationSchema = z.object({
  roleCode: z.string(),
  roleName: z.string(),
  scopeType: ScopeTypeSchema,
  /** "Everyone", "Their direct reports", "Department is Roto"... */
  scopeLabel: z.string(),
  permissions: z.array(PermissionCodeSchema),
  /** Why the person has it: "Given by Eva Admin on 2026-12-01" or "Rule: …". */
  reason: z.string(),
  source: z.enum(['assigned', 'rule']),
});
export type AccessGrantExplanation = z.infer<typeof AccessGrantExplanationSchema>;

export const PersonAccessDtoSchema = z.object({
  employeeId: z.string(),
  employeeCode: z.string(),
  name: z.string(),
  hasAccount: z.boolean(),
  accountStatus: z.string().nullable(),
  permissions: z.array(PermissionCodeSchema),
  grants: z.array(AccessGrantExplanationSchema),
});
export type PersonAccessDto = z.infer<typeof PersonAccessDtoSchema>;

export const WhoCanDtoSchema = z.object({
  permission: PermissionCodeSchema,
  people: z.array(
    z.object({
      employeeId: z.string(),
      employeeCode: z.string(),
      name: z.string(),
      scopeLabels: z.array(z.string()),
      reasons: z.array(z.string()),
    }),
  ),
});
export type WhoCanDto = z.infer<typeof WhoCanDtoSchema>;

export const AccessPersonQuerySchema = z.object({ employeeId: ObjectIdStringSchema });
export const WhoCanQuerySchema = z.object({ permission: PermissionCodeSchema });

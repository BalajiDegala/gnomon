import type { AuthUser, LeaveAttachmentContentDto, LeaveRequestDto } from '@gnomon/shared';
import { Types } from 'mongoose';

import { HttpError } from '../../middleware/errors.js';
import { Employee } from '../employees/employee.model.js';
import { LeaveAttachment, type LeaveAttachmentDocument } from './leave-attachment.model.js';
import { LeaveRequest, type LeaveRequestDocument } from './leave.model.js';
import { leaveRequestDto } from './leave.service.js';

export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_REQUEST = 5;

/** The file type from its first bytes; the name and browser-reported type are not trusted. */
export function detectAttachmentType(data: Buffer): LeaveAttachmentDocument['contentType'] | null {
  if (data.length >= 4 && data.subarray(0, 4).toString('latin1') === '%PDF') {
    return 'application/pdf';
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    data.length >= 8 &&
    data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'image/png';
  }
  return null;
}

export function cleanAttachmentName(name: string): string {
  const cleaned = name
    .replace(/[\\/]/g, '_')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 200);
  return cleaned || 'document';
}

/**
 * Who may see a request's documents: the employee, the request's approvers,
 * and HR/administrators who manage leave policy.
 */
export function canViewLeaveAttachments(
  user: AuthUser,
  request: Pick<
    LeaveRequestDocument,
    'employeeId' | 'managerEmployeeId' | 'approver2EmployeeId' | 'approver2EmployeeIds'
  >,
): boolean {
  if (String(request.employeeId) === user.employeeId) return true;
  if (String(request.managerEmployeeId) === user.employeeId) return true;
  if (request.approver2EmployeeId && String(request.approver2EmployeeId) === user.employeeId) {
    return true;
  }
  if ((request.approver2EmployeeIds ?? []).some((id) => String(id) === user.employeeId)) {
    return true;
  }
  return user.permissions.includes('policy:manage');
}

/** Lean reads return BSON Binary for Buffer fields. */
function toBuffer(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) return value;
  const binary = value as { buffer?: Uint8Array };
  if (binary?.buffer) return Buffer.from(binary.buffer);
  throw new HttpError(500, 'The document could not be read', 'ATTACHMENT_UNREADABLE');
}

async function findRequest(requestId: string): Promise<LeaveRequestDocument> {
  const request = await LeaveRequest.findById(requestId).lean().exec();
  if (!request) throw new HttpError(404, 'Leave request not found', 'LEAVE_NOT_FOUND');
  return request;
}

/** The employee attaches a document (e.g. a medical certificate) to their own request. */
export async function addLeaveAttachment(
  user: AuthUser,
  requestId: string,
  file: { fileName: string; data: Buffer },
): Promise<LeaveRequestDto> {
  const request = await findRequest(requestId);
  if (String(request.employeeId) !== user.employeeId) {
    throw new HttpError(403, 'Only the employee can add documents to this request', 'FORBIDDEN');
  }
  if (request.status === 'cancelled' || request.status === 'rejected') {
    throw new HttpError(
      409,
      'Documents cannot be added to a cancelled or rejected request',
      'LEAVE_CLOSED',
    );
  }
  if (file.data.length === 0) {
    throw new HttpError(400, 'Choose a file to upload', 'FILE_REQUIRED');
  }
  if (file.data.length > MAX_ATTACHMENT_BYTES) {
    throw new HttpError(413, 'Documents can be at most 5 MB', 'FILE_TOO_LARGE');
  }
  const contentType = detectAttachmentType(file.data);
  if (!contentType) {
    throw new HttpError(400, 'Upload a PDF, JPG or PNG file', 'FILE_TYPE_NOT_ALLOWED');
  }
  if ((request.attachments ?? []).length >= MAX_ATTACHMENTS_PER_REQUEST) {
    throw new HttpError(
      409,
      `A request can have at most ${MAX_ATTACHMENTS_PER_REQUEST} documents`,
      'TOO_MANY_FILES',
    );
  }

  const attachment = await LeaveAttachment.create({
    leaveRequestId: request._id,
    employeeId: request.employeeId,
    fileName: cleanAttachmentName(file.fileName),
    contentType,
    size: file.data.length,
    data: file.data,
    uploadedByUserId: new Types.ObjectId(user.id),
  });
  const updated = await LeaveRequest.findOneAndUpdate(
    {
      _id: request._id,
      [`attachments.${MAX_ATTACHMENTS_PER_REQUEST - 1}`]: { $exists: false },
    },
    {
      $push: {
        attachments: {
          attachmentId: attachment._id,
          fileName: attachment.fileName,
          contentType,
          size: attachment.size,
          uploadedAt: attachment.createdAt,
        },
      },
    },
    { returnDocument: 'after' },
  )
    .lean()
    .exec();
  if (!updated) {
    await LeaveAttachment.deleteOne({ _id: attachment._id }).exec();
    throw new HttpError(
      409,
      `A request can have at most ${MAX_ATTACHMENTS_PER_REQUEST} documents`,
      'TOO_MANY_FILES',
    );
  }
  const employee = await Employee.findById(updated.employeeId).lean().exec();
  if (!employee) throw new HttpError(404, 'Employee profile not found', 'EMPLOYEE_NOT_FOUND');
  return leaveRequestDto(updated, employee);
}

/** The document's content for someone allowed to see it. */
export async function getLeaveAttachment(
  user: AuthUser,
  requestId: string,
  attachmentId: string,
): Promise<LeaveAttachmentContentDto> {
  const request = await findRequest(requestId);
  if (!canViewLeaveAttachments(user, request)) {
    throw new HttpError(403, 'You cannot view documents on this request', 'FORBIDDEN');
  }
  const attachment = await LeaveAttachment.findOne({
    _id: attachmentId,
    leaveRequestId: request._id,
  })
    .lean()
    .exec();
  if (!attachment) throw new HttpError(404, 'Document not found', 'ATTACHMENT_NOT_FOUND');
  return {
    fileName: attachment.fileName,
    contentType: attachment.contentType,
    dataBase64: toBuffer(attachment.data).toString('base64'),
  };
}

/** The employee removes a document while the request is still pending. */
export async function removeLeaveAttachment(
  user: AuthUser,
  requestId: string,
  attachmentId: string,
): Promise<LeaveRequestDto> {
  const request = await findRequest(requestId);
  if (String(request.employeeId) !== user.employeeId) {
    throw new HttpError(403, 'Only the employee can remove documents', 'FORBIDDEN');
  }
  if (request.status !== 'pending_manager' && request.status !== 'pending_hr') {
    throw new HttpError(
      409,
      'Documents can be removed only while the request is pending',
      'LEAVE_CLOSED',
    );
  }
  const id = new Types.ObjectId(attachmentId);
  const updated = await LeaveRequest.findOneAndUpdate(
    { _id: request._id },
    { $pull: { attachments: { attachmentId: id } } },
    { returnDocument: 'after' },
  )
    .lean()
    .exec();
  await LeaveAttachment.deleteOne({ _id: id, leaveRequestId: request._id }).exec();
  const employee = await Employee.findById(request.employeeId).lean().exec();
  if (!updated || !employee) throw new HttpError(404, 'Leave request not found', 'LEAVE_NOT_FOUND');
  return leaveRequestDto(updated, employee);
}

import { model, Schema, type Types } from 'mongoose';

/**
 * A document attached to a leave request (e.g. a medical certificate for sick
 * leave). The file is stored in MongoDB; the request keeps a summary of it.
 */
export interface LeaveAttachmentDocument {
  _id: Types.ObjectId;
  leaveRequestId: Types.ObjectId;
  employeeId: Types.ObjectId;
  fileName: string;
  contentType: 'application/pdf' | 'image/jpeg' | 'image/png';
  size: number;
  data: Buffer;
  uploadedByUserId: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const leaveAttachmentSchema = new Schema<LeaveAttachmentDocument>(
  {
    leaveRequestId: { type: Schema.Types.ObjectId, ref: 'LeaveRequest', required: true },
    employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true },
    fileName: { type: String, required: true, trim: true, maxlength: 200 },
    contentType: {
      type: String,
      enum: ['application/pdf', 'image/jpeg', 'image/png'],
      required: true,
    },
    size: { type: Number, required: true, min: 1 },
    data: { type: Buffer, required: true },
    uploadedByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

leaveAttachmentSchema.index({ leaveRequestId: 1, createdAt: 1 });

export const LeaveAttachment = model<LeaveAttachmentDocument>(
  'LeaveAttachment',
  leaveAttachmentSchema,
);

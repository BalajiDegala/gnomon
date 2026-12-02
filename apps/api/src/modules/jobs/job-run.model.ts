import { model, Schema, type Types } from 'mongoose';

/** One row per job and run key (e.g. a date), so a daily job runs once across replicas. */
export interface JobRunDocument {
  _id: Types.ObjectId;
  job: string;
  runKey: string;
  startedAt: Date;
  finishedAt: Date | null;
  ok: boolean | null;
  summary: Record<string, unknown> | null;
}

const jobRunSchema = new Schema<JobRunDocument>({
  job: { type: String, required: true },
  runKey: { type: String, required: true },
  startedAt: { type: Date, required: true },
  finishedAt: { type: Date, default: null },
  ok: { type: Boolean, default: null },
  summary: { type: Schema.Types.Mixed, default: null },
});
jobRunSchema.index({ job: 1, runKey: 1 }, { unique: true });

export const JobRun = model<JobRunDocument>('JobRun', jobRunSchema);

/** Claims (job, runKey); false when another run already claimed it. */
export async function claimJobRun(job: string, runKey: string, now = new Date()) {
  try {
    await JobRun.create({ job, runKey, startedAt: now });
    return true;
  } catch (error) {
    if ((error as { code?: number }).code === 11000) return false;
    throw error;
  }
}

export async function finishJobRun(
  job: string,
  runKey: string,
  ok: boolean,
  summary: Record<string, unknown>,
) {
  await JobRun.updateOne({ job, runKey }, { $set: { finishedAt: new Date(), ok, summary } }).exec();
}

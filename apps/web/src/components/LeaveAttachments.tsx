import type { LeaveRequestDto } from '@gnomon/shared';
import { Alert, Box, Button, IconButton, Stack, Tooltip, Typography } from '@mui/material';
import { FileText, Paperclip, Trash2, Upload } from 'lucide-react';
import { useRef, useState } from 'react';

import {
  LEAVE_ATTACHMENT_ACCEPT,
  LEAVE_ATTACHMENT_MAX_BYTES,
  useLeaveAttachments,
} from '../lib/leaves';

function formatSize(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Problem with a chosen file before it is sent, or null when it can be uploaded. */
export function leaveAttachmentProblem(file: File): string | null {
  if (file.size === 0) return `${file.name} is empty.`;
  if (file.size > LEAVE_ATTACHMENT_MAX_BYTES) return `${file.name} is larger than 5 MB.`;
  if (!/\.(pdf|jpe?g|png)$/i.test(file.name)) return `${file.name} is not a PDF, JPG or PNG.`;
  return null;
}

/**
 * Documents on a leave request (e.g. a medical certificate): everyone who can
 * see the request can open them; the employee can add and remove them.
 */
export function LeaveAttachments({
  request,
  canManage,
}: {
  request: LeaveRequestDto;
  /** The employee viewing their own request. */
  canManage: boolean;
}) {
  const attachments = useLeaveAttachments();
  const input = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState('');
  const closed = request.status === 'cancelled' || request.status === 'rejected';
  const pending = request.status === 'pending_manager' || request.status === 'pending_hr';
  const canUpload = canManage && !closed && request.attachments.length < 5;

  if (!canManage && request.attachments.length === 0) return null;

  const open = async (attachmentId: string) => {
    setProblem('');
    // Open the tab now: browsers block tabs opened after waiting for the download.
    const tab = window.open('', '_blank');
    try {
      const file = await attachments.fetch(request.id, attachmentId);
      const bytes = Uint8Array.from(atob(file.dataBase64), (char) => char.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: file.contentType }));
      if (tab) {
        tab.location.href = url;
      } else {
        const link = document.createElement('a');
        link.href = url;
        link.download = file.fileName;
        link.click();
      }
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error) {
      tab?.close();
      setProblem(error instanceof Error ? error.message : 'The document could not be opened.');
    }
  };

  const upload = async (files: FileList | null) => {
    setProblem('');
    for (const file of Array.from(files ?? [])) {
      const issue = leaveAttachmentProblem(file);
      if (issue) {
        setProblem(issue);
        continue;
      }
      try {
        await attachments.upload(request.id, file);
      } catch (error) {
        setProblem(error instanceof Error ? error.message : `${file.name} could not be uploaded.`);
      }
    }
    if (input.current) input.current.value = '';
  };

  return (
    <Box sx={{ pt: 2, borderTop: '1px solid', borderColor: 'divider' }}>
      <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
        <Typography sx={{ fontSize: 12.5, fontWeight: 800 }}>
          {request.medicalCertificateRequired || request.casualKind === 'sick'
            ? 'Medical certificate'
            : 'Documents'}
        </Typography>
        {canUpload && (
          <>
            <input
              ref={input}
              type="file"
              hidden
              multiple
              accept={LEAVE_ATTACHMENT_ACCEPT}
              onChange={(event) => void upload(event.target.files)}
            />
            <Button
              size="small"
              startIcon={<Upload size={15} />}
              disabled={attachments.isUpdating}
              onClick={() => input.current?.click()}
            >
              {attachments.isUpdating ? 'Uploading…' : 'Upload'}
            </Button>
          </>
        )}
      </Stack>
      {problem && (
        <Alert severity="error" sx={{ mt: 1 }} onClose={() => setProblem('')}>
          {problem}
        </Alert>
      )}
      {request.attachments.length === 0 ? (
        <Typography sx={{ mt: 0.5, color: 'text.secondary', fontSize: 11.5 }}>
          {request.medicalCertificateRequired
            ? 'A medical certificate is required for this sick leave. Upload a PDF, JPG or PNG (up to 5 MB).'
            : 'No documents. You can upload a PDF, JPG or PNG (up to 5 MB).'}
        </Typography>
      ) : (
        <Stack spacing={0.5} sx={{ mt: 0.75 }}>
          {request.attachments.map((attachment) => (
            <Stack
              key={attachment.id}
              direction="row"
              sx={{ alignItems: 'center', gap: 1, minWidth: 0 }}
            >
              <FileText size={16} />
              <Button
                size="small"
                sx={{ justifyContent: 'flex-start', textTransform: 'none', minWidth: 0, flex: 1 }}
                onClick={() => void open(attachment.id)}
              >
                <Typography noWrap sx={{ fontSize: 12 }}>
                  {attachment.fileName}
                </Typography>
              </Button>
              <Typography sx={{ color: 'text.secondary', fontSize: 11, flex: '0 0 auto' }}>
                {formatSize(attachment.size)}
              </Typography>
              {canManage && pending && (
                <Tooltip title="Remove document">
                  <IconButton
                    size="small"
                    aria-label={`Remove ${attachment.fileName}`}
                    disabled={attachments.isUpdating}
                    onClick={() =>
                      void attachments
                        .remove(request.id, attachment.id)
                        .catch((error) =>
                          setProblem(
                            error instanceof Error ? error.message : 'Could not remove it.',
                          ),
                        )
                    }
                  >
                    <Trash2 size={15} />
                  </IconButton>
                </Tooltip>
              )}
            </Stack>
          ))}
        </Stack>
      )}
    </Box>
  );
}

/** File picker for the new-request form; files are uploaded once the request is created. */
export function LeaveAttachmentPicker({
  files,
  onChange,
  required,
}: {
  files: File[];
  onChange: (files: File[]) => void;
  required: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState('');
  return (
    <Box>
      <input
        ref={input}
        type="file"
        hidden
        multiple
        accept={LEAVE_ATTACHMENT_ACCEPT}
        onChange={(event) => {
          const chosen = Array.from(event.target.files ?? []);
          const issues = chosen.map(leaveAttachmentProblem).filter(Boolean);
          setProblem(issues.join(' '));
          const valid = chosen.filter((file) => !leaveAttachmentProblem(file));
          onChange([...files, ...valid].slice(0, 5));
          event.target.value = '';
        }}
      />
      <Button
        size="small"
        variant="outlined"
        startIcon={<Paperclip size={15} />}
        disabled={files.length >= 5}
        onClick={() => input.current?.click()}
      >
        {required ? 'Attach medical certificate' : 'Attach document'}
      </Button>
      <Typography sx={{ mt: 0.5, color: 'text.secondary', fontSize: 11 }}>
        PDF, JPG or PNG, up to 5 MB each.{' '}
        {required ? 'You can also upload it later from the request.' : ''}
      </Typography>
      {problem && (
        <Typography sx={{ mt: 0.5, color: 'error.main', fontSize: 11.5 }}>{problem}</Typography>
      )}
      {files.map((file, index) => (
        <Stack key={`${file.name}-${index}`} direction="row" sx={{ alignItems: 'center', gap: 1 }}>
          <FileText size={15} />
          <Typography noWrap sx={{ fontSize: 12, flex: 1 }}>
            {file.name} ({formatSize(file.size)})
          </Typography>
          <IconButton
            size="small"
            aria-label={`Remove ${file.name}`}
            onClick={() => onChange(files.filter((_, position) => position !== index))}
          >
            <Trash2 size={14} />
          </IconButton>
        </Stack>
      ))}
    </Box>
  );
}

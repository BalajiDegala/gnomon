import {
  type ImportSitePreferencesResult,
  type SitePreferencesFile,
  SitePreferencesFileSchema,
  type SitePreferencesSection,
  sitePreferencesSectionLabels,
  sitePreferencesSectionsIn,
} from '@gnomon/shared';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Checkbox,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { Download, FileJson, Lock, Upload } from 'lucide-react';
import { useRef, useState } from 'react';

import { useSitePreferencesTransfer } from '../lib/site-preferences';

function today(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** First problem in a file that is not a Gnomon site preferences export. */
function describeProblem(error: { issues: { path: PropertyKey[]; message: string }[] }): string {
  const issue = error.issues[0];
  if (!issue) return 'The file could not be read.';
  if (issue.path[0] === 'format' || issue.path[0] === 'version') {
    return 'This is not a Gnomon site preferences file (exported from this page).';
  }
  return `${issue.path.join(' › ') || 'File'}: ${issue.message}`;
}

/**
 * Export every site preference to a JSON file, or import one (e.g. from
 * another Gnomon). Passwords are never in the file; an import previews the
 * changes first and asks for the administrator's password to apply them.
 */
export function SitePreferencesTransferSection({
  onSaved,
}: {
  onSaved: (message: string) => void;
}) {
  const transfer = useSitePreferencesTransfer();
  const input = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState('');
  const [file, setFile] = useState<{ name: string; content: SitePreferencesFile } | null>(null);
  const [sections, setSections] = useState<SitePreferencesSection[]>([]);
  const [preview, setPreview] = useState<ImportSitePreferencesResult | null>(null);
  const [password, setPassword] = useState('');

  if (!transfer.canManage) return null;

  const download = async () => {
    setProblem('');
    try {
      const content = await transfer.exportFile();
      const blob = new Blob([`${JSON.stringify(content, null, 2)}\n`], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `gnomon-site-preferences-${today()}.json`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      onSaved('Site preferences exported. Passwords are not included in the file.');
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'The export failed.');
    }
  };

  const runPreview = async (content: SitePreferencesFile, chosen: SitePreferencesSection[]) => {
    setPreview(null);
    if (chosen.length === 0) return;
    try {
      setPreview(await transfer.importFile({ file: content, sections: chosen, dryRun: true }));
    } catch {
      // Shown from transfer.importError.
    }
  };

  const choose = async (chosen: File | undefined) => {
    if (input.current) input.current.value = '';
    if (!chosen) return;
    setProblem('');
    if (chosen.size > 900 * 1024) {
      setProblem(`${chosen.name} is too large for a site preferences file.`);
      return;
    }
    let json: unknown;
    try {
      json = JSON.parse(await chosen.text());
    } catch {
      setProblem(`${chosen.name} is not valid JSON.`);
      return;
    }
    const parsed = SitePreferencesFileSchema.safeParse(json);
    if (!parsed.success) {
      setProblem(`${chosen.name}: ${describeProblem(parsed.error)}`);
      return;
    }
    const present = sitePreferencesSectionsIn(parsed.data);
    if (present.length === 0) {
      setProblem(`${chosen.name} has no settings in it.`);
      return;
    }
    transfer.resetImport();
    setPassword('');
    setFile({ name: chosen.name, content: parsed.data });
    setSections(present);
    await runPreview(parsed.data, present);
  };

  const toggle = (section: SitePreferencesSection) => {
    if (!file) return;
    const next = sections.includes(section)
      ? sections.filter((item) => item !== section)
      : [...sections, section];
    setSections(next);
    void runPreview(file.content, next);
  };

  const close = () => {
    if (transfer.isImporting) return;
    setFile(null);
    setPreview(null);
    setPassword('');
    transfer.resetImport();
  };

  const apply = async () => {
    if (!file) return;
    try {
      const result = await transfer.importFile({
        file: file.content,
        sections,
        dryRun: false,
        password,
      });
      const changed = result.sections.reduce((sum, section) => sum + section.changes.length, 0);
      const warnings = result.sections.reduce((sum, section) => sum + section.warnings.length, 0);
      onSaved(
        `Imported ${file.name}: ${changed} change${changed === 1 ? '' : 's'} saved${
          warnings ? `, ${warnings} item${warnings === 1 ? '' : 's'} skipped (see below)` : ''
        }.`,
      );
      setPreview(result);
      setPassword('');
      if (warnings === 0) close();
    } catch {
      // Shown from transfer.importError (e.g. a wrong password); nothing was saved.
    }
  };

  const totalChanges =
    preview?.sections.reduce((sum, section) => sum + section.changes.length, 0) ?? 0;
  const applied = preview !== null && !preview.dryRun;

  return (
    <Card sx={{ boxShadow: 'none' }}>
      <CardContent sx={{ p: { xs: 2.5, md: 3 } }}>
        <Stack
          direction={{ xs: 'column', md: 'row' }}
          sx={{ alignItems: { md: 'center' }, justifyContent: 'space-between', gap: 2 }}
        >
          <Box>
            <Typography sx={{ fontSize: 15, fontWeight: 800 }}>
              Export or import settings (JSON)
            </Typography>
            <Typography sx={{ mt: 0.35, color: 'text.secondary', fontSize: 11.5 }}>
              Back up work shifts, outgoing email, directory sign-in and sync, tips and department
              approvers, or copy them to another Gnomon. Passwords are never exported; an import
              keeps the passwords already saved here.
            </Typography>
          </Box>
          <Stack direction={{ xs: 'column', sm: 'row' }} sx={{ gap: 1, flex: '0 0 auto' }}>
            <Button
              variant="outlined"
              startIcon={
                transfer.isExporting ? (
                  <CircularProgress size={15} color="inherit" />
                ) : (
                  <Download size={16} />
                )
              }
              disabled={transfer.isExporting}
              onClick={() => void download()}
            >
              Export JSON
            </Button>
            <Button
              variant="outlined"
              startIcon={<Upload size={16} />}
              onClick={() => input.current?.click()}
            >
              Import JSON
            </Button>
            <input
              ref={input}
              hidden
              type="file"
              accept=".json,application/json"
              onChange={(event) => void choose(event.target.files?.[0])}
            />
          </Stack>
        </Stack>
        {problem && (
          <Alert severity="error" sx={{ mt: 2 }} onClose={() => setProblem('')}>
            {problem}
          </Alert>
        )}
      </CardContent>

      <Dialog open={Boolean(file)} onClose={close} fullWidth maxWidth="md">
        <DialogTitle sx={{ fontSize: 18, fontWeight: 850 }}>
          <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
            <FileJson size={19} />
            {applied ? 'Import finished' : `Import ${file?.name ?? ''}`}
          </Stack>
        </DialogTitle>
        <DialogContent dividers>
          <Stack spacing={2}>
            {file?.content.exportedAt && (
              <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>
                Exported {new Date(file.content.exportedAt).toLocaleString()}.
              </Typography>
            )}
            {!applied && (
              <Box>
                <Typography sx={{ fontSize: 13, fontWeight: 750 }}>Import these parts</Typography>
                <Stack direction="row" sx={{ flexWrap: 'wrap', columnGap: 1 }}>
                  {file &&
                    sitePreferencesSectionsIn(file.content).map((section) => (
                      <FormControlLabel
                        key={section}
                        control={
                          <Checkbox
                            size="small"
                            checked={sections.includes(section)}
                            onChange={() => toggle(section)}
                            disabled={transfer.isImporting}
                          />
                        }
                        label={
                          <Typography sx={{ fontSize: 13 }}>
                            {sitePreferencesSectionLabels[section]}
                          </Typography>
                        }
                      />
                    ))}
                </Stack>
              </Box>
            )}
            {transfer.importError && <Alert severity="error">{transfer.importError.message}</Alert>}
            {transfer.isImporting && !preview && (
              <Stack direction="row" sx={{ gap: 1, alignItems: 'center' }}>
                <CircularProgress size={16} />
                <Typography sx={{ fontSize: 13 }}>Comparing with the current settings…</Typography>
              </Stack>
            )}
            {preview && (
              <Stack spacing={1.25}>
                {!applied && (
                  <Alert severity={totalChanges ? 'info' : 'success'}>
                    {totalChanges
                      ? `${totalChanges} change${totalChanges === 1 ? '' : 's'} would be saved. Nothing has been changed yet.`
                      : 'These settings already match the file. There is nothing to import.'}
                  </Alert>
                )}
                {preview.sections.map((section) => (
                  <Box
                    key={section.section}
                    sx={{ p: 1.25, border: '1px solid var(--g-border)', borderRadius: '10px' }}
                  >
                    <Typography sx={{ fontSize: 13, fontWeight: 800 }}>
                      {sitePreferencesSectionLabels[section.section]}
                      <Box
                        component="span"
                        sx={{ ml: 1, color: 'text.secondary', fontWeight: 500, fontSize: 12 }}
                      >
                        {section.changes.length} {applied ? 'saved' : 'to change'}
                        {section.unchanged ? `, ${section.unchanged} unchanged` : ''}
                        {section.warnings.length ? `, ${section.warnings.length} skipped` : ''}
                      </Box>
                    </Typography>
                    {section.changes.length > 0 && (
                      <Box
                        component="ul"
                        sx={{
                          m: 0,
                          mt: 0.5,
                          pl: 2.5,
                          fontSize: 12.5,
                          maxHeight: 160,
                          overflowY: 'auto',
                        }}
                      >
                        {section.changes.map((change, index) => (
                          <li key={index}>{change}</li>
                        ))}
                      </Box>
                    )}
                    {section.warnings.map((warning, index) => (
                      <Alert key={index} severity="warning" sx={{ mt: 0.75, py: 0 }}>
                        {warning}
                      </Alert>
                    ))}
                  </Box>
                ))}
              </Stack>
            )}
            {!applied && totalChanges > 0 && (
              <TextField
                size="small"
                type="password"
                label="Your password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="current-password"
                helperText="Required to apply the import: the password you sign in to Gnomon with."
                slotProps={{
                  input: { startAdornment: <Lock size={15} style={{ marginRight: 8 }} /> },
                }}
              />
            )}
          </Stack>
        </DialogContent>
        <DialogActions sx={{ p: 2 }}>
          <Button color="inherit" onClick={close} disabled={transfer.isImporting}>
            {applied ? 'Close' : 'Cancel'}
          </Button>
          {!applied && (
            <Button
              variant="contained"
              disabled={!preview || totalChanges === 0 || !password || transfer.isImporting}
              startIcon={
                transfer.isImporting && preview ? (
                  <CircularProgress size={15} color="inherit" />
                ) : undefined
              }
              onClick={() => void apply()}
            >
              Apply {totalChanges || ''} change{totalChanges === 1 ? '' : 's'}
            </Button>
          )}
        </DialogActions>
      </Dialog>
    </Card>
  );
}

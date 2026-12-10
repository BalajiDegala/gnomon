import { describe, expect, it } from 'vitest';

import { isExcludedFromSync, isSingleAccountExclusion } from './ldap.js';

const account = (username: string, dn = `CN=${username},OU=Staff,DC=d2,DC=com`) => ({
  username,
  dn,
});

describe('directory sync exclusions', () => {
  it('match a login name exactly, ignoring case', () => {
    expect(isExcludedFromSync(account('GuestWifi'), ['guestwifi'])).toBe(true);
    expect(isExcludedFromSync(account('guestwifi2'), ['guestwifi'])).toBe(false);
  });

  it('match login patterns with *', () => {
    expect(isExcludedFromSync(account('temp.render01'), ['temp*'])).toBe(true);
    expect(isExcludedFromSync(account('asha.temp'), ['temp*'])).toBe(false);
    expect(isExcludedFromSync(account('qa.test'), ['*.test'])).toBe(true);
    expect(isExcludedFromSync(account('qa_test'), ['*.test'])).toBe(false);
    expect(isExcludedFromSync(account('svc-backup-1'), ['svc-*-1'])).toBe(true);
  });

  it('match everything inside an OU', () => {
    expect(
      isExcludedFromSync(account('render', 'CN=render,OU=service-accounts,DC=d2,DC=com'), [
        'OU=service-accounts',
      ]),
    ).toBe(true);
    expect(isExcludedFromSync(account('asha'), ['OU=service-accounts'])).toBe(false);
  });

  it('tell single-account rules from patterns and OUs', () => {
    expect(isSingleAccountExclusion('temp.user')).toBe(true);
    expect(isSingleAccountExclusion('temp*')).toBe(false);
    expect(isSingleAccountExclusion('OU=Temp')).toBe(false);
  });
});

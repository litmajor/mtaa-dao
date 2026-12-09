import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

function read(relativePath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relativePath), 'utf8');
}

describe('authentication user query projections', () => {
  it('uses id-only projections for registration and password-reset existence checks', () => {
    const registration = read('server/api/auth_register.ts');
    const passwordReset = read('server/passwordReset.ts');

    expect(registration).toMatch(/\.select\(\{ id: users\.id \}\)/);
    expect(passwordReset).toMatch(/\.select\(\{ id: users\.id \}\)/);
  });

  it('does not select whole users rows for auth session lookup', () => {
    const authUser = read('server/api/auth_user.ts');

    expect(authUser).toMatch(/\.select\(\{\s*id: users\.id,/);
    expect(authUser).not.toMatch(/\.select\(\)\s*\.from\(users\)/);
  });
});

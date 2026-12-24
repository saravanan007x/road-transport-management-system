import { describe,expect,it } from 'vitest';
import { encrypt,decrypt } from './crypto';
describe('confidential payment details',()=>{it('encrypts with random authenticated nonces',()=>{process.env.DATA_ENCRYPTION_KEY='a'.repeat(64);const first=encrypt('Account reference 123');const second=encrypt('Account reference 123');expect(first).not.toBe(second);expect(first).not.toContain('123');expect(decrypt(first)).toBe('Account reference 123');});});

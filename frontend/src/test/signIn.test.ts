import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ApiError } from '@/api/client';
import { localPath, signInProblem, ssoProblem, ssoStart } from '@/lib/signIn';
import { PRESETS, presetOf } from '@/lib/sso';

describe('signing in', () => {
  it('goes on to a page of Nexora only', () => {
    assert.equal(localPath('/logs?q=error'), '/logs?q=error');
    for (const bad of [null, '', 'https://evil.example', '//evil.example', '/\\evil.example', '/a\\b', 'javascript:alert(1)', '/login?next=/login']) assert.equal(localPath(bad), '/', String(bad));
  });

  it('says in words what went wrong, and for how long', () => {
    assert.equal(signInProblem(new ApiError('invalid_credentials', 401)), 'That username and password do not belong together.');
    assert.equal(signInProblem(new ApiError('account_locked (retry in 900s)', 423)), 'Too many wrong tries. Try again in 15 minutes.');
    assert.equal(signInProblem(new ApiError('too_many_requests (retry in 20s)', 429)), 'Too many tries. Try again in a minute.');
    assert.match(signInProblem(new TypeError('fetch failed')), /does not answer/);
    assert.equal(signInProblem(new ApiError('something_new', 400, 'From the server.')), 'From the server.');
  });

  it('knows how a provider can send somebody back', () => {
    assert.equal(ssoProblem(null, 'X'), null);
    assert.equal(ssoProblem('made_up', 'X'), null);
    assert.match(ssoProblem('unavailable', 'Authelia')!, /^Authelia can not be reached/);
    assert.equal(ssoStart('https://nexora.example.com', '/logs?a=1&b=2'), 'https://nexora.example.com/api/auth/sso/start?to=%2Flogs%3Fa%3D1%26b%3D2');
  });
});

describe('providers', () => {
  it('recognises one by its address, then by its name', () => {
    assert.equal(presetOf('https://accounts.google.com', 'Work').id, 'google');
    assert.equal(presetOf('https://sso.example.com/application/o/nexora/', '').id, 'authentik');
    assert.equal(presetOf('https://sso.example.com/realms/home', '').id, 'keycloak');
    assert.equal(presetOf('https://auth.example.com', 'authelia').id, 'authelia');
    assert.equal(presetOf('https://auth.example.com', 'Google').id, 'other');
  });

  it('asks each for an identity', () => {
    for (const p of PRESETS) assert.ok(p.scopes.split(' ').includes('openid'), p.id);
  });
});

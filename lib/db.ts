// Dexie schema (section 6). Shared by background, side panel and dashboard (same extension origin).
import Dexie, { type EntityTable } from 'dexie';
import { DB_NAME } from './constants';
import { isSecretLabel } from './secrets';
import { decodeEntities } from './utils';
import type { Answer, Application, PinnedJd, Profile, RequestLogEntry, ResumeVersion } from './types';

export class ApplyMindDB extends Dexie {
  profile!: EntityTable<Profile, 'id'>;
  answers!: EntityTable<Answer, 'id'>;
  applications!: EntityTable<Application, 'id'>;
  resumeVersions!: EntityTable<ResumeVersion, 'id'>;
  requestLog!: EntityTable<RequestLogEntry, 'id'>;
  pinnedJd!: EntityTable<PinnedJd, 'id'>;

  constructor(name: string = DB_NAME) {
    super(name);
    this.version(1).stores({
      profile: 'id',
      answers: 'id, fieldType, type, sourceSite, lastUsed',
      applications: 'id, company, role, site, status, appliedOn',
      resumeVersions: 'id, applicationId, track, createdOn',
      requestLog: 'id, timestamp, task',
      pinnedJd: 'id',
    });
    // Up to v1.0.0 a password or one-time code typed on a job site could be saved as an answer. Remove them.
    this.version(2).upgrade((tx) =>
      tx.table<Answer>('answers').filter((a) => isSecretLabel(a.question)).delete(),
    );
  }
}

export const db = new ApplyMindDB();

export const TABLE_NAMES = ['profile', 'answers', 'applications', 'resumeVersions', 'requestLog', 'pinnedJd'] as const;
export type TableName = (typeof TABLE_NAMES)[number];

export async function getProfile(database: ApplyMindDB = db): Promise<Profile | undefined> {
  return database.profile.get('me');
}

export async function saveProfile(profile: Profile, database: ApplyMindDB = db): Promise<void> {
  await database.profile.put({ ...profile, id: 'me', updatedAt: Date.now() });
}

/** Up to Phase 4 a name could be saved as "AI &amp; Data". Not a database version, so older builds can still open the data. */
export async function repairNames(database: ApplyMindDB = db): Promise<void> {
  await database.applications
    .filter((a) => decodeEntities(a.role) !== a.role || decodeEntities(a.company) !== a.company)
    .modify((a) => {
      a.role = decodeEntities(a.role);
      a.company = decodeEntities(a.company);
    });
}

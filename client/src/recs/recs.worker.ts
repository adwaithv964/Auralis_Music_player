import { deserializeProfile } from './profile';
import { reRankMMR } from './scorer';
import type { CandidateTrack, ScoredPick, SerializedProfile } from './types';

export interface RecsWorkerInput {
  requestId: number;
  candidates: CandidateTrack[];
  profile: SerializedProfile;
  context: {
    userId: string;
    dateStr: string;
    hourBucket: 'night' | 'morning' | 'afternoon' | 'evening';
    year: number;
    targetLanguage: string;
    targetLanguages?: string[];
    recentlyPlayed: string[];
    likedIds: string[];
  };
  limit: number;
}

export interface RecsWorkerOutput {
  requestId: number;
  picks: ScoredPick[];
}

self.onmessage = (ev: MessageEvent<RecsWorkerInput>) => {
  const msg = ev.data;
  const profile = deserializeProfile(msg.profile);
  const picks = reRankMMR(
    msg.candidates,
    profile,
    {
      userId: msg.context.userId,
      dateStr: msg.context.dateStr,
      hourBucket: msg.context.hourBucket,
      year: msg.context.year,
      targetLanguage: msg.context.targetLanguage,
      targetLanguages: msg.context.targetLanguages,
      recentlyPlayed: new Set(msg.context.recentlyPlayed),
      likedIds: new Set(msg.context.likedIds),
    },
    msg.limit,
  );
  const out: RecsWorkerOutput = {
    requestId: msg.requestId,
    picks,
  };
  self.postMessage(out);
};

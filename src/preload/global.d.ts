import type { LiaSubsApi } from '../shared/api';

declare global {
  interface Window {
    liasubs: LiaSubsApi;
  }
}

export {};

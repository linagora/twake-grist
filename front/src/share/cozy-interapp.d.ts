// The part of cozy-interapp the share page uses: the package ships no types
declare module "cozy-interapp" {
  export interface IntentServiceAPI {
    getData(): unknown;
    notifyReadyToUse(): void;
    cancel(): void;
    throw(error: Error): void;
  }
  export class Intents {
    constructor(options: { client: unknown });
    createService(intentId: string | null, window: Window, options?: { requireFrameAncestors?: boolean }): Promise<IntentServiceAPI>;
  }
}

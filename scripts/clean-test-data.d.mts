// Types for clean-test-data.mjs, for the test suites' TypeScript setup files.
export declare function cleanTestData(options?: {
  apiUrl?: string;
  email?: string;
  password?: string;
  since?: Date | null;
  dryRun?: boolean;
  log?: (message: string) => void;
}): Promise<{ workspaces: number; users: number; found?: { workspaces: number; users: number } }>;

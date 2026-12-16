declare module 'node:fs' {
  export function existsSync(p: string): boolean;
  export function readFileSync(p: string): Uint8Array;
}

declare module 'node:path' {
  export function resolve(...paths: string[]): string;
  export function join(...paths: string[]): string;
}

declare const process: {
  cwd(): string;
};

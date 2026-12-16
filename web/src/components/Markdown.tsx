import { createContext, lazy, Suspense } from 'react';
import type { ResolveToolFile } from './ToolStep';

export const MarkdownFiles = createContext<{
  sessionId: string;
  resolveToolFile: ResolveToolFile;
  onPreviewFile?: (path: string, name: string) => void;
} | null>(null);

export const preloadMarkdown = () => import('./MarkdownRenderer');
const Renderer = lazy(preloadMarkdown);
export function Markdown({
  children,
  streaming = false,
}: {
  children: string;
  streaming?: boolean;
}) {
  return (
    <Suspense fallback={<div className="markdown markdown-loading">{children}</div>}>
      <Renderer streaming={streaming}>{children}</Renderer>
    </Suspense>
  );
}

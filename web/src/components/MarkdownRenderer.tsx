import {
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ComponentProps,
} from 'react';
import { Streamdown, defaultRehypePlugins, type AnimateOptions, type Components } from 'streamdown';
import type { Root } from 'hast';
import { visit } from 'unist-util-visit';
import { api } from '../api';
import { MarkdownFiles } from './Markdown';

// Keep the plugin and renderers stable across token updates so old text keeps its place.
const reveal: AnimateOptions = {
  animation: 'gewuReveal',
  duration: 380,
  easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
  sep: 'char',
  stagger: 10,
  maxBacklogMs: 180,
};
type RevealStyle = CSSProperties & {
  '--sd-duration'?: string;
  '--sd-delay'?: string;
  '--sd-animation'?: string;
};
function RevealSpan({ node: _node, style, ...props }: ComponentProps<'span'> & { node?: unknown }) {
  const next = style as RevealStyle | undefined;
  const bornTiming = useRef<RevealStyle | undefined>(undefined);
  if (next?.['--sd-animation'] && !bornTiming.current) {
    bornTiming.current = {
      '--sd-duration': next['--sd-duration'],
      '--sd-delay': next['--sd-delay'],
    };
  }
  // Later token commits mark old spans as already visible. Preserve an in-flight
  // fade's original clock instead of cutting it short on the very next delta.
  return (
    <span {...props} style={bornTiming.current ? { ...style, ...bornTiming.current } : style} />
  );
}
// Carry relative Markdown destinations through Streamdown's URL checks as inert fragments.
// Resolve at render time so a file that arrives after the message can become clickable.
const filePrefix = '#workspace-file=';
function markWorkspaceLinks() {
  return (tree: Root) => {
    visit(tree, 'element', (node) => {
      if (node.tagName !== 'a') return;
      const href = node.properties.href;
      if (typeof href !== 'string' || /^(?:#|[a-z][\w+.-]*:)/i.test(href)) return;
      node.properties.href = filePrefix + href.split(/[?#]/, 1)[0];
    });
  };
}
const filePlugins = [markWorkspaceLinks, ...Object.values(defaultRehypePlugins)];

function workspacePath(encoded: string) {
  try {
    const path = decodeURIComponent(encoded).replace(/^(?:\.\/)+/, '');
    if (/[\\:]/.test(path) || path.split('/').some((part) => !part || part.startsWith('.'))) return;
    return path;
  } catch {
    return;
  }
}

function MarkdownLink({ href, children }: ComponentProps<'a'> & { node?: unknown }) {
  const files = useContext(MarkdownFiles);
  if (!files || !href?.startsWith(filePrefix)) {
    return (
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    );
  }
  const path = workspacePath(href.slice(filePrefix.length));
  const file = path && files.resolveToolFile(path);
  if (!file) return <span title="当前会话中找不到此文件">{children}</span>;
  const download = api.download(files.sessionId, file.targetPath);
  const preview = files.onPreviewFile;
  if (!preview || /\.(zip|tar|gz|bz2|xz|7z|rar|docx?|xlsx?|pptx?|npy|npz|h5|nc)$/i.test(file.name))
    return (
      <a href={download} download title={`下载 ${file.name}`}>
        {children}
      </a>
    );
  return (
    <a
      href={download}
      title={`预览 ${file.name}`}
      onClick={(event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        preview(file.path, file.name);
      }}
    >
      {children}
    </a>
  );
}

const components: Components = {
  a: MarkdownLink,
  img: ({ alt }) => <span className="image-reference">[图片：{alt || '请下载查看'}]</span>,
  span: RevealSpan,
  // A natural-height wrapper avoids the library's capped table overflowing into following text.
  table: ({ children }) => (
    <div className="markdown-table-scroll">
      <table>{children}</table>
    </div>
  ),
};
const motionQuery = '(prefers-reduced-motion: reduce)';
const motionSnapshot = () => window.matchMedia(motionQuery).matches;
function subscribeMotion(onChange: () => void) {
  const query = window.matchMedia(motionQuery);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

export default function MarkdownRenderer({
  children,
  streaming = false,
}: {
  children: string;
  streaming?: boolean;
}) {
  const files = useContext(MarkdownFiles);
  const reducedMotion = useSyncExternalStore(subscribeMotion, motionSnapshot, () => false);
  const [settling, setSettling] = useState(streaming);
  useEffect(() => {
    if (reducedMotion) {
      setSettling(false);
      return;
    }
    if (streaming) {
      setSettling(true);
      return;
    }
    // Let the last token's fade finish even if Pi settles in the same update.
    const timer = setTimeout(() => setSettling(false), 600);
    return () => clearTimeout(timer);
  }, [streaming, reducedMotion]);
  const animate = !reducedMotion && (streaming || settling);
  return (
    <div
      className="markdown-surface"
      data-stream-state={streaming ? 'streaming' : animate ? 'settling' : 'complete'}
      aria-busy={streaming}
    >
      <Streamdown
        className="markdown"
        mode={animate ? 'streaming' : 'static'}
        isAnimating={animate}
        animated={reveal}
        controls={false}
        components={components}
        rehypePlugins={files ? filePlugins : undefined}
      >
        {children}
      </Streamdown>
    </div>
  );
}

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import markitdownExtension from '../extensions/markitdown/index.ts';
import pdfExtension from '../extensions/pdf/index.ts';
import ocrExtension from '../extensions/ocr/index.ts';
import { runPythonTool } from '../extensions/shared/py-tool.ts';
import { findManifestsSync, type ToolEnvManifest } from '../extensions/shared/tool-env.ts';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'extra-tools-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'a.docx'), 'placeholder');
  return dir;
}

test('new extensions register their tools', () => {
  const names = (extension: (pi: unknown) => void) => {
    const registered: string[] = [];
    extension({ registerTool: (tool: { name: string }) => registered.push(tool.name) } as never);
    return registered;
  };
  assert.deepEqual(names(markitdownExtension), ['doc_to_markdown']);
  assert.deepEqual(names(pdfExtension), ['html_to_pdf', 'docx_to_pdf']);
  assert.deepEqual(names(ocrExtension), ['image_ocr', 'pdf_ocr_text']);
});

test('python tool bridge sends the tool name and arguments to the runner', async (t) => {
  const dir = workspace(t);
  const fake = join(dir, 'fake-runner.cjs');
  writeFileSync(
    fake,
    "let raw='';process.stdin.on('data',c=>raw+=c);process.stdin.on('end',()=>{const r=JSON.parse(raw);process.stdout.write(JSON.stringify({status:'completed',result:{received:r}}));});",
  );
  const manifest: ToolEnvManifest = {
    env: 'demo',
    extension: 'demo',
    requirements: join(dir, 'requirements.txt'),
    modules: [],
  };
  const result = await runPythonTool({
    tool: 'demo_tool',
    cwd: dir,
    args: { answer: 42 },
    manifest,
    runner: 'unused.py',
    root: dir,
    command: [process.execPath, fake],
  });
  assert.equal(result.status, 'completed');
  assert.deepEqual(result.result, { received: { tool: 'demo_tool', arguments: { answer: 42 } } });
});

test('the pdf env manifest declares mammoth plus the chromium post-install step', () => {
  const pdf = findManifestsSync(ROOT).find((manifest) => manifest.env === 'pdf');
  assert.ok(pdf, 'pdf manifest should exist');
  assert.deepEqual(pdf!.postInstall, [['-m', 'playwright', 'install', 'chromium']]);
  assert.deepEqual(pdf!.modules, ['playwright', 'mammoth']);
  const ocr = findManifestsSync(ROOT).find((manifest) => manifest.env === 'ocr');
  assert.deepEqual(ocr!.modules, ['rapidocr', 'onnxruntime', 'pypdfium2', 'PIL']);
  assert.equal(findManifestsSync(ROOT).some((manifest) => manifest.env === 'office'), false);
});

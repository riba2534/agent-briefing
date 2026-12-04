import { Hono } from 'hono';
import type { AppDeps, AppEnv } from '../context';
import { agentGuide } from '../docs/agent-guide';
import { llmsTxt } from '../docs/llms';
import { openApiDocument } from '../docs/openapi';

/** /agent-guide.md、/llms.txt、/openapi.json（子项 B2）：公开，内容里的地址都换成 PUBLIC_URL。 */
export function docsRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { publicUrl } = deps.config;
  const guide = agentGuide(publicUrl);
  const llms = llmsTxt(publicUrl);
  const openapi = JSON.stringify(openApiDocument(publicUrl), null, 2);
  const cache = 'public, max-age=300';

  app.get('/agent-guide.md', (c) =>
    c.body(guide, 200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': cache }),
  );
  app.get('/llms.txt', (c) => c.body(llms, 200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': cache }));
  app.get('/openapi.json', (c) =>
    c.body(openapi, 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cache }),
  );
  return app;
}

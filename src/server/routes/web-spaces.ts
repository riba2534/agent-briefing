import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { AppDeps, AppEnv } from '../context';
import { getOwnedApiKey, getOwnedFolder, getOwnedSpace } from '../auth/access';
import { currentUser, requireUser } from '../auth/session';
import type { FolderRow, SpaceRow } from '../auth/rows';
import { bodyObject, readJson } from '../lib/validate';
import { buildFolderTree, createFolder, deleteFolder, updateFolder } from '../accounts/folders';
import {
  createKeyForSpace,
  createSpace,
  deleteSpace,
  listKeys,
  listSpaces,
  revokeKey,
  spaceDTO,
  updateSpace,
} from '../accounts/spaces';
import { boardForWeb } from '../pages/live';
import type {
  ApiKeyDTO,
  BoardResponse,
  CreateApiKeyResponse,
  FolderNodeDTO,
  FolderTreeResponse,
  OkResponse,
  SpaceDTO,
} from '../../shared/web-api';

const spaceName = z
  .string({ error: '空间名称必须是字符串' })
  .trim()
  .min(1, '空间名称不能为空')
  .max(60, '空间名称最多 60 个字');
const spaceDescription = z.string({ error: '空间描述必须是字符串' }).trim().max(200, '空间描述最多 200 个字');
// 目录名的具体规则由 checkFolderName 校验，这里只挡住超长输入
const folderName = z.string({ error: '目录名必须是字符串' }).max(1000, '目录名太长');
const folderParent = z.string({ error: 'parentId 必须是目录 id 或 null' }).max(200).nullable();
const keyName = z.string({ error: 'key 名称必须是字符串' }).trim().min(1, 'key 名称不能为空').max(60, 'key 名称最多 60 个字');

const createSpaceSchema = z.object({ name: spaceName, description: spaceDescription.optional() }, bodyObject);
const updateSpaceSchema = z.object({ name: spaceName.optional(), description: spaceDescription.optional() }, bodyObject);
const deleteSpaceSchema = z.object({ confirmName: z.string({ error: '请输入空间名称确认删除' }).max(1000) }, bodyObject);
const createFolderSchema = z.object({ parentId: folderParent.optional(), name: folderName }, bodyObject);
const updateFolderSchema = z.object({ name: folderName.optional(), parentId: folderParent.optional() }, bodyObject);
const createKeySchema = z.object({ name: keyName }, bodyObject);

/** 空间、目录、API key 的网页接口（子项 B1）。按 id 访问的对象一律经过 auth/access.ts 的归属检查。 */
export function webSpaceRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const db = deps.db;

  const ownedSpace = (c: Context<AppEnv>): SpaceRow => getOwnedSpace(db, currentUser(c), c.req.param('spaceId') ?? '');
  const ownedFolder = (c: Context<AppEnv>): FolderRow => getOwnedFolder(db, currentUser(c), c.req.param('folderId') ?? '');
  /** 请求体里的 parentId：undefined 不变，null 表示空间根，字符串要经过归属检查。 */
  const ownedParent = (c: Context<AppEnv>, parentId: string | null | undefined): FolderRow | null | undefined => {
    if (parentId === undefined || parentId === null) return parentId;
    return getOwnedFolder(db, currentUser(c), parentId);
  };

  /* ---------------- 空间 ---------------- */

  app.get('/spaces', requireUser, (c) => c.json({ items: listSpaces(db, currentUser(c)) } satisfies { items: SpaceDTO[] }));

  app.post('/spaces', requireUser, async (c) => {
    const body = await readJson(c, createSpaceSchema);
    return c.json({ space: createSpace(deps, currentUser(c), body) } satisfies { space: SpaceDTO }, 201);
  });

  app.get('/spaces/:spaceId', requireUser, (c) => c.json({ space: spaceDTO(db, ownedSpace(c)) } satisfies { space: SpaceDTO }));

  // 空间的看板：事项和展示页（活页）、待处理的份数
  app.get('/spaces/:spaceId/board', requireUser, (c) => c.json<BoardResponse>(boardForWeb(deps, ownedSpace(c).id)));

  app.patch('/spaces/:spaceId', requireUser, async (c) => {
    const space = ownedSpace(c);
    const body = await readJson(c, updateSpaceSchema);
    return c.json({ space: updateSpace(deps, space, body) } satisfies { space: SpaceDTO });
  });

  app.delete('/spaces/:spaceId', requireUser, async (c) => {
    const space = ownedSpace(c);
    const body = await readJson(c, deleteSpaceSchema);
    deleteSpace(deps, space, body.confirmName);
    return c.json({ ok: true } satisfies OkResponse);
  });

  /* ---------------- 目录 ---------------- */

  app.get('/spaces/:spaceId/folders', requireUser, (c) => {
    const { folders, rootPageCount } = buildFolderTree(db, ownedSpace(c).id);
    return c.json({ folders, rootPageCount } satisfies FolderTreeResponse);
  });

  app.post('/spaces/:spaceId/folders', requireUser, async (c) => {
    const space = ownedSpace(c);
    const body = await readJson(c, createFolderSchema);
    const parent = ownedParent(c, body.parentId) ?? null;
    return c.json({ folder: createFolder(deps, space, parent, body.name) } satisfies { folder: FolderNodeDTO }, 201);
  });

  app.patch('/folders/:folderId', requireUser, async (c) => {
    const folder = ownedFolder(c);
    const body = await readJson(c, updateFolderSchema);
    const parent = ownedParent(c, body.parentId);
    return c.json({ folder: updateFolder(deps, folder, { name: body.name, parent }) } satisfies { folder: FolderNodeDTO });
  });

  app.delete('/folders/:folderId', requireUser, (c) => {
    deleteFolder(deps, ownedFolder(c));
    return c.json({ ok: true } satisfies OkResponse);
  });

  /* ---------------- API key ---------------- */

  app.get('/spaces/:spaceId/keys', requireUser, (c) => c.json({ items: listKeys(db, ownedSpace(c)) } satisfies { items: ApiKeyDTO[] }));

  app.post('/spaces/:spaceId/keys', requireUser, async (c) => {
    const space = ownedSpace(c);
    const body = await readJson(c, createKeySchema);
    return c.json(createKeyForSpace(deps, space, currentUser(c), body.name) satisfies CreateApiKeyResponse, 201);
  });

  app.post('/keys/:keyId/revoke', requireUser, (c) => {
    const key = getOwnedApiKey(db, currentUser(c), c.req.param('keyId') ?? '');
    return c.json({ key: revokeKey(deps, key) } satisfies { key: ApiKeyDTO });
  });

  return app;
}

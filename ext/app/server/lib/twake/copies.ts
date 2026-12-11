import { ApiError } from "app/common/ApiError";
import { docSessionFromRequest, makeExceptionalDocSession } from "app/server/lib/DocSession";
import { GristServer } from "app/server/lib/GristServer";
import { homeWorkspace } from "app/server/lib/twake/store";
import { createTmpDir, globalUploadSet } from "app/server/lib/uploads";

import * as fse from "fs-extra";
import * as path from "path";

/**
 * Copies a document for a person, as "Duplicate" does it in Grist: a frozen
 * copy of its file, taken as the download of an owner takes it, imported in the
 * Home workspace of her personal site, as her. Returns the id of the copy.
 *
 * shortcut: the file is read by this server, which must run the document (a home server that runs documents too,
 * as a single Grist does); with separate doc workers, the copy must go through the worker of the source. Upgrade then.
 */
export async function copyDocument(gristServer: GristServer, sourceId: string, userId: number, role: string,
  title: string) {
  if (!gristServer.hasDocManager()) { throw new ApiError("this server does not run documents", 501); }
  const db = gristServer.getHomeDBManager();
  const docManager = gristServer.getDocManager();
  const user = await db.getUser(userId);
  const email = user?.loginEmail;
  // As the download of Grist: an owner copies all; anyone else, only when the access rules of the document let her
  // read all of it
  if (role !== "owners") {
    const docAuth = await db.getDocAuthCached({ urlId: sourceId, userId });
    const asHer = { userId, user, fullUser: user && { id: userId, email, name: user.name }, docAuth, headers: {},
      get: () => undefined } as any;
    const activeDoc = await docManager.fetchDoc(makeExceptionalDocSession("system"), sourceId);
    if (!await activeDoc.canDownload(docSessionFromRequest(asHer))) {
      throw new ApiError("the access rules of the document keep part of it from her", 403);
    }
  }
  const personal = email ? (await db.getUserByLogin(email)).personalOrg : null;
  if (!personal) { throw new ApiError("no personal site", 403); }
  const workspaces = db.unwrapQueryResult(await db.getOrgWorkspaces({ userId }, personal.id));
  const home = homeWorkspace(workspaces);
  if (!home) { throw new ApiError("no workspace in the personal site", 403); }

  const storage = docManager.storageManager;
  let frozen: string;
  try {
    frozen = await storage.getCopy(sourceId);
  } catch (err) {
    // A document never opened has no file yet: opening it makes one, as the download does
    if (!String((err as Error).message).match(/does not exist yet/)) { throw err; }
    await docManager.fetchDoc(makeExceptionalDocSession("system"), sourceId);
    frozen = await storage.getCopy(sourceId);
  }
  const { tmpDir, cleanupCallback } = await createTmpDir({});
  const file = path.join(tmpDir, "copy.grist");
  await fse.move(frozen, file);
  // The upload is the person's: the import finds it under her access id
  const uploadId = globalUploadSet.registerUpload(
    [{ absPath: file, origName: `${title}.grist`, size: (await fse.stat(file)).size, ext: ".grist" }],
    tmpDir, cleanupCallback, docManager.makeAccessId(userId));
  // A request of this server to itself: Grist reads its address for its telemetry
  const socket = { remoteAddress: "127.0.0.1" };
  const created = await docManager.importDocToWorkspace({ userId, headers: {}, socket, connection: socket } as any, {
    userId, uploadId, documentName: title, workspaceId: home.id,
  });
  return created.id;
}

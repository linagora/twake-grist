import { HomeDBManager } from "app/gen-server/lib/homedb/HomeDBManager";
import { CoreCreate } from "app/server/lib/coreCreator";
import { GristServer } from "app/server/lib/GristServer";
import { ICreate } from "app/server/lib/ICreate";
import log from "app/server/lib/log";
import { createTwakeAuditLogger } from "app/server/lib/twake/auditLogger";
import { addTwakeEndpoints } from "app/server/lib/twake/endpoints";
import { createPublisher, Publisher } from "app/server/lib/twake/publisher";
import { ensureTables } from "app/server/lib/twake/store";

import { Express } from "express";

class TwakeCreate extends CoreCreate {
  private _publisher?: Publisher;

  public override AuditLogger(dbManager: HomeDBManager, _gristServer: GristServer) {
    return createTwakeAuditLogger(dbManager, this._getPublisher());
  }

  public override addExtraHomeEndpoints(gristServer: GristServer, app: Express) {
    super.addExtraHomeEndpoints(gristServer, app);
    addTwakeEndpoints(gristServer, app, this._getPublisher());
    ensureTables(gristServer.getHomeDBManager()).catch((err) => {
      log.error(`twake: tables not made: ${err.message}`);
      process.exit(1);
    });
  }

  // One connection for the process: the home and doc parts of a server each ask for an audit logger
  private _getPublisher() {
    return this._publisher ??= createPublisher(process.env.TWAKE_AMQP_URL);
  }
}

let create: ICreate | undefined;

// Built on first use, as the core stub does: after AppSettings is read from the database
export function getCreate(): ICreate {
  return create ??= new TwakeCreate();
}

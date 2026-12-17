/**
 * @fileoverview Supervisor identity (systemd unit name / launchd job label).
 *
 * Three things now write or look for the same supervisor job: `install.sh`, the
 * in-app self-updater (`web/self-update.ts` detects it to decide how to restart),
 * and `conclavehub service install`. The names live here so they cannot drift apart,
 * because a mismatch is silent in the worst way: `service install` would happily
 * create a SECOND job alongside the installer's, and two servers sharing one data
 * dir and one tmux socket attach PTYs to each other's live sessions
 * (see config/instance.ts).
 *
 * The names are instance-scoped for exactly that reason: a `CONCLAVEHUB_INSTANCE=beta`
 * build writing `com.conclavehub.web` would overwrite the production LaunchAgent. The
 * DEFAULT instance keeps the historical names byte-identical, so existing installs
 * and every unit install.sh has already written are unaffected.
 *
 * @module config/service-names
 */

import { CONCLAVEHUB_INSTANCE } from './instance.js';

/**
 * Instance name reduced to characters that are safe in a filename and in a
 * launchd label. `CONCLAVEHUB_INSTANCE` is arbitrary operator input.
 */
const SAFE_INSTANCE = CONCLAVEHUB_INSTANCE.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);

/** systemd user unit: `conclavehub-web.service`, or `conclavehub-web-beta.service` for a beta. */
export const SYSTEMD_UNIT = `conclavehub-web${SAFE_INSTANCE ? `-${SAFE_INSTANCE}` : ''}.service`;

/** launchd job label: `com.conclavehub.web`, or `com.conclavehub.beta.web` for a beta. */
export const LAUNCHD_LABEL = SAFE_INSTANCE ? `com.conclavehub.${SAFE_INSTANCE}.web` : 'com.conclavehub.web';

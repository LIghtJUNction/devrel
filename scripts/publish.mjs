// Copyright (C) 2026 LIghtJUNction. SPDX-License-Identifier: AGPL-3.0-or-later.
import { resolve } from 'node:path';
import { readConfig } from '../src/config.mjs';
import { publish } from '../src/publish.mjs';

const config = await readConfig(process.env.DEVREL_CONFIG ?? 'config.json');
console.log(JSON.stringify(await publish(resolve(process.env.DEVREL_DATA ?? 'data'), resolve(process.env.DEVREL_OUTPUT ?? '_site'), config), null, 2));

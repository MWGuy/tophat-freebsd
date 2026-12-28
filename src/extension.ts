// TopHat: An elegant system resource monitor for the GNOME shell
// Copyright (C) 2020 Todd Kulesza <todd@dropline.net>

// This file is part of TopHat.

// TopHat is free software: you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.

// TopHat is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
// GNU General Public License for more details.

// You should have received a copy of the GNU General Public License
// along with TopHat. If not, see <https://www.gnu.org/licenses/>.

import Gio from 'gi://Gio';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { sysctlReadSync } from './helpers.js';
import { Vitals, CpuModel } from './vitals.js';
import { TopHatContainer } from './container.js';
import { CpuMonitor } from './cpu.js';
import { MemMonitor } from './mem.js';
import { DiskMonitor } from './disk.js';
import { NetMonitor } from './net.js';
import { TopHatMonitor } from './monitor.js';

enum MenuPosition {
  LeftEdge,
  Left,
  Center,
  Right,
  RightEdge,
}

export default class TopHat extends Extension {
  private gsettings?: Gio.Settings;
  private signals = new Array<number>();
  private vitals?: Vitals;
  private container?: TopHatContainer;

  public enable() {
    this.gsettings = this.getSettings();
    const cpuModel = this.parseCpuOverview();
    this.vitals = new Vitals(cpuModel, this.gsettings);
    this.vitals.start();
    this.addToPanel();
    const id = this.gsettings.connect('changed::position-in-panel', () => {
      this.addToPanel();
    });
    this.signals.push(id);
  }

  public disable() {
    this.container?.destroy();
    this.container = undefined;
    this.signals.forEach((s) => {
      this.gsettings?.disconnect(s);
    });
    this.signals.length = 0;
    this.gsettings = undefined;
    this.vitals?.stop();
    this.vitals = undefined;
  }

  private parseCpuOverview(): CpuModel {
    const tempCandidates = [
      'dev.cpu.0.temperature',
      'dev.amdtemp.0.core0.sensor0',
      'hw.acpi.thermal.tz0.temperature',
    ];
    const info = sysctlReadSync([
      'hw.model',
      'hw.ncpu',
      'kern.smp.packages',
      ...tempCandidates,
    ]);

    const model = info.get('hw.model') || 'Unknown';
    const cores = Math.max(1, parseInt(info.get('hw.ncpu') || '1') || 1);
    const sockets = Math.max(
      1,
      parseInt(info.get('kern.smp.packages') || '1') || 1
    );

    const tempMonitors = new Map<number, string>();
    for (const key of tempCandidates) {
      if (info.has(key)) {
        tempMonitors.set(0, key);
        break;
      }
    }

    return new CpuModel(model, cores, sockets, tempMonitors);
  }

  private addToPanel() {
    if (!this.gsettings) {
      console.warn('[TopHat] error in addToPanel(): gsettings does not exist');
      return;
    }
    this.container?.destroy();
    this.container = new TopHatContainer(0.5, 'TopHat');
    this.container.addMonitor(new CpuMonitor(this.metadata, this.gsettings));
    this.container.addMonitor(new MemMonitor(this.metadata, this.gsettings));
    this.container.addMonitor(new DiskMonitor(this.metadata, this.gsettings));
    this.container.addMonitor(new NetMonitor(this.metadata, this.gsettings));
    const pref = this.getPreferredPanelAttributes();
    this.container = Main.panel.addToStatusArea(
      'TopHat',
      this.container,
      pref.position,
      pref.box
    );

    this.container?.monitors.forEach((m: TopHatMonitor) => {
      if (this.vitals) {
        m.bindVitals(this.vitals);
        Main.panel._onMenuSet(m);
      }
    });

    // Trigger notifications for properties that were set during init and will not change
    this.vitals?.notify('cpu-model');
    this.vitals?.notify('summary-interval');
  }

  private getPreferredPanelAttributes() {
    let box = 'right';
    let position = 0;
    switch (this.gsettings?.get_enum('position-in-panel')) {
      case MenuPosition.LeftEdge:
        box = 'left';
        position = 0;
        break;
      case MenuPosition.Left:
        box = 'left';
        position = -1;
        break;
      case MenuPosition.Center:
        box = 'center';
        position = 1;
        break;
      case MenuPosition.Right:
        box = 'right';
        position = 0;
        break;
      case MenuPosition.RightEdge:
        box = 'right';
        position = -1;
        break;
      default:
        console.warn('[TopHat] Unknown value for position-in-panel');
    }
    return { box, position };
  }
}

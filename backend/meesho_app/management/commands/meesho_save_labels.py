"""
The last step of a labels run — automatic (sync worker: MeeshoAutoLabelsJob)
or a Generate on Meesho Orders (MeeshoLabelJob, --trigger MANUAL).

Takes every business's labels Meesho made in one run (MeeshoSyncRun LABELS
with result.batch == --batch) — and earlier runs' labels that never reached
the labels table (label_keep) — merges them into one PDF sorted by parent SKU —
exactly as Meesho Orders' "Download merged labels" does, saving them to the
labels table too, so Order Scan has them — and keeps the PDF (MeeshoLabelFile)
for Meesho Orders' "Latest labels": Print / Download, after Meesho's own link
has expired. With --send it also goes to Telegram and/or email
(meesho_app.notify) — off for now.

Prints one line of JSON: labels, pages, the kept file's id.
"""

import json

from django.core.management.base import BaseCommand

from meesho_app import label_keep
from meesho_app.models import MeeshoLabelFile


class Command(BaseCommand):
    help = "Merge, sort and keep one automatic run's Meesho labels (optionally send them)."

    def add_arguments(self, parser):
        parser.add_argument("--batch", required=True)
        parser.add_argument("--summary", default="")
        parser.add_argument("--send", action="store_true", help="Also send the PDF to Telegram/email.")
        parser.add_argument("--quiet-empty", action="store_true",
                            help="Send nothing when no labels were made (a retry that found nothing new).")
        parser.add_argument("--carry-hours", type=int, default=None,
                            help=f"Take in earlier runs' labels not in Labels yet from this far back (default {label_keep.CARRY_HOURS}).")
        parser.add_argument("--trigger", choices=[MeeshoLabelFile.TRIGGER_AUTO, MeeshoLabelFile.TRIGGER_MANUAL],
                            default=MeeshoLabelFile.TRIGGER_AUTO)

    def handle(self, *args, batch, summary, send, trigger, quiet_empty=False, **opts):
        # An automatic run sends when Meesho → Settings says so.
        if trigger == MeeshoLabelFile.TRIGGER_AUTO and not send:
            from meesho_app.models import MeeshoAutoSetting
            send = MeeshoAutoSetting.get().send_labels
        out = label_keep.keep(batch, trigger=trigger, summary=summary, send=send, quiet_empty=quiet_empty,
                              carry_hours=opts.get("carry_hours") or label_keep.CARRY_HOURS)
        self.stdout.write(json.dumps(out, default=str))

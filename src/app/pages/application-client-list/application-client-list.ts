import { Component, DestroyRef, HostListener, computed, inject, signal } from '@angular/core';
import { PageHeader } from '../../shared/page-header';
import { toObservable, takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { form, FormField } from '@angular/forms/signals';
import {
  debounceTime,
  distinctUntilChanged,
  tap,
  switchMap,
  catchError,
  of,
  finalize,
  Subscription,
} from 'rxjs';
import {
  SearchPayload,
  UpdateClientSettingsPayload,
  PublicJwk,
  SetPublicKeyPayload,
  ClientSummary,
} from '../../constants/model';
import { PaginatedResponse, ErrorResponse } from '../../constants/response.model';
import { toErrorResponse, isSuccessResponse } from '../../constants/schema';
import { IP_ENTRY, parseAllowlist } from '../../constants/ip';
import { ApplicationClientService } from '../../services/application-client/application-client-service';
import { RouterLink } from '@angular/router';

interface ApplicationClientItem {
  id: string;
  clinetName: string;
  applicationName: string;
  applicationId: string;
  strictHttpStatus: boolean;
  ipAllowlist: string[];
  requireAssertion: boolean;
  trustForwardedContext?: boolean;
  trustForwardHeader?: boolean; // name used by the list response
  isActive?: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

interface ClientRow {
  id: string;
  clientName: string; // also the clientId sent to the API
  applicationName: string;
  ipAllowlist: string[];
  strictHttpStatus: boolean;
  requireAssertion: boolean;
  trustForwardedContext: boolean;
  isActive: boolean | null; // null = the list response did not say
  created: string;
  lastUsed: string;
}

type ClientAction = 'promote' | 'rotate' | 'cancelRotation';

interface SettingsFormModel {
  ipAllowlist: string; // edited as text, one entry per line
  trustForwardedContext: boolean;
  strictHttpStatus: boolean;
  requireAssertion: boolean;
  isActive: boolean;
}

interface ActionResponse {
  statusCode: number;
  message?: string;
  data?: { clientId: string; key: string; name: string };
}

const ACTION_TEXT: Record<
  ClientAction,
  { title: string; body: string; button: string; done: string }
> = {
  promote: {
    title: 'Promote new secret',
    body: 'The new secret becomes the only valid secret. The current secret will stop working, so make sure your application has been updated first.',
    button: 'Promote',
    done: 'New secret is now the only valid secret',
  },
  rotate: {
    title: 'Rotate secret',
    body: 'A new secret will be generated and shown once. The current secret keeps working until you promote the new one.',
    button: 'Rotate',
    done: 'Rotation started',
  },
  cancelRotation: {
    title: 'Cancel rotation',
    body: 'The pending new secret will be discarded. The current secret is unaffected.',
    button: 'Cancel rotation',
    done: 'Rotation cancelled',
  },
};

const dateFmt = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  timeZone: 'Africa/Lagos',
});

const dateTimeFmt = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Africa/Lagos',
});

function isPaginated(res: unknown): res is PaginatedResponse<any> {
  return !!res && typeof res === 'object' && 'meta' in res && Array.isArray((res as any).data);
}

/** Same result as the Node snippet: EC P-256 key pair, public JWK + PKCS#8 PEM private key. */
async function generateAssertionKeyPair(): Promise<{ jwk: PublicJwk; privateKeyPem: string }> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const pub = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', pair.privateKey);

  const b64 = btoa(String.fromCharCode(...new Uint8Array(pkcs8)));
  const privateKeyPem = `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`;

  // Only these four fields, matching the payload the API expects
  return { jwk: { kty: 'EC', crv: 'P-256', x: pub.x!, y: pub.y! }, privateKeyPem };
}

@Component({
  selector: 'app-application-client-list',
  imports: [PageHeader, FormField, RouterLink],
  templateUrl: './application-client-list.html',
  styleUrl: './application-client-list.css',
})
export class ApplicationClientList {
  private readonly service = inject(ApplicationClientService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly actionText = ACTION_TEXT;

  protected readonly filterOptions = [
    { label: 'All fields', value: '' },
    { label: 'Client', value: 'clinetName' },
    { label: 'Application', value: 'applicationName' },
  ];
  protected readonly pageSizes = [10, 25, 50, 100];

  private readonly filterModel = signal({ search: '', filter: '' });
  protected readonly filters = form(this.filterModel);

  private readonly applied = signal({ keyword: '', filter: '' });
  protected readonly page = signal(1);
  protected readonly pageSize = signal(10);
  private readonly reloadTick = signal(0);

  protected readonly rows = signal<ClientRow[]>([]);
  protected readonly total = signal(0);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly copiedId = signal<string | null>(null);

  // ---- row actions ----
  /** Open actions menu. Fixed-positioned so the table's overflow container can't clip it. */
  protected readonly menu = signal<{ row: ClientRow; top: number; right: number } | null>(null);
  protected readonly notice = signal<{ kind: 'success' | 'error'; text: string } | null>(null);
  protected readonly busy = signal(false);

  protected readonly confirm = signal<{ type: ClientAction; row: ClientRow } | null>(null);
  protected readonly confirmError = signal<string | null>(null);

  protected readonly settingsRow = signal<ClientRow | null>(null);
  protected readonly settingsError = signal<string | null>(null);
  protected readonly ipError = signal<string | null>(null);
  private readonly settingsModel = signal<SettingsFormModel>({
    ipAllowlist: '',
    trustForwardedContext: false,
    strictHttpStatus: false,
    requireAssertion: false,
    isActive: true,
  });
  protected readonly s = form(this.settingsModel);

  /** Secret returned by rotate; shown once. */
  protected readonly newKey = signal<{ clientId: string; key: string; message: string } | null>(
    null,
  );
  protected readonly keyCopied = signal(false);

  /** Generated assertion key pair; shown once, the private key never leaves the browser. */
  protected readonly keyPair = signal<{
    clientId: string;
    message: string;
    privateKeyPem: string;
    payloadJson: string;
  } | null>(null);
  protected readonly pairCopied = signal<'pem' | 'jwk' | null>(null);

  // ---- summary dialog ----
  protected readonly summaryRow = signal<ClientRow | null>(null);
  protected readonly summary = signal<ClientSummary | null>(null);
  protected readonly summaryLoading = signal(false);
  protected readonly summaryError = signal<string | null>(null);
  private summarySub?: Subscription;

  /** Display-ready rows for the summary dialog. */
  protected readonly summaryView = computed(() => {
    const s = this.summary();
    if (!s) return null;
    const yn = (on: boolean) => ({ on, text: on ? 'Yes' : 'No' });
    const fmt = (iso: string | null, empty: string) =>
      iso ? dateTimeFmt.format(new Date(iso)) : empty;
    return {
      isActive: s.isActive,
      flags: [
        { label: 'Legacy secret', ...yn(s.hasLegacySecret) },
        { label: 'Current secret (v2)', ...yn(s.hasV2Secret) },
        { label: 'Rotation in progress', ...yn(s.rotationInProgress) },
        { label: 'Public key registered', ...yn(s.hasPublicKey) },
        { label: 'Require assertion', ...yn(s.requireAssertion) },
        { label: 'Trust forwarded context', ...yn(s.trustForwardedContext) },
        { label: 'Strict HTTP status', ...yn(s.strictHttpStatus) },
      ],
      secretRotatedAt: fmt(s.secretRotatedAt, 'Never'),
      lastUsedAt: fmt(s.lastUsedAt, 'Never'),
      ipAllowlist: s.ipAllowlist ?? [],
    };
  });

  protected readonly totalPages = computed(() =>
    Math.max(1, Math.ceil(this.total() / this.pageSize())),
  );
  protected readonly from = computed(() =>
    this.total() === 0 ? 0 : (this.page() - 1) * this.pageSize() + 1,
  );
  protected readonly to = computed(() => Math.min(this.page() * this.pageSize(), this.total()));
  protected readonly canPrev = computed(() => this.page() > 1 && !this.loading());
  protected readonly canNext = computed(() => this.page() < this.totalPages() && !this.loading());
  protected readonly isFiltered = computed(() => !!this.applied().keyword);

  constructor() {
    toObservable(
      computed(() => {
        const f = this.filterModel();
        return { keyword: f.search.trim(), filter: f.filter };
      }),
    )
      .pipe(
        debounceTime(350),
        distinctUntilChanged((a, b) => a.keyword === b.keyword && a.filter === b.filter),
        takeUntilDestroyed(),
      )
      .subscribe((f) => {
        const cur = this.applied();
        if (f.keyword === cur.keyword && f.filter === cur.filter) return;
        this.applied.set(f);
        this.page.set(1);
      });

    const request = computed(() => ({
      ...this.applied(),
      page: this.page(),
      pageSize: this.pageSize(),
      tick: this.reloadTick(),
    }));

    toObservable(request)
      .pipe(
        tap(() => {
          this.loading.set(true);
          this.error.set(null);
        }),
        switchMap((q) => {
          const payload: SearchPayload = {
            page: q.page,
            pageSize: q.pageSize,
            keyword: q.keyword,
            filter: q.filter,
            sortBy: 'createdAt',
            sortOrder: 'desc',
          };
          return this.service.search(payload).pipe(
            catchError((err) => {
              console.error('Error fetching application clients:', err);
              return of(null);
            }),
          );
        }),
        takeUntilDestroyed(),
      )
      .subscribe((res) => this.handleSearchResult(res));
  }

  private handleSearchResult(res: PaginatedResponse<any> | ErrorResponse | null): void {
    this.loading.set(false);

    if (!isPaginated(res)) {
      this.rows.set([]);
      this.total.set(0);
      this.error.set(
        (res as { message?: string } | null)?.message ?? 'Could not load application clients.',
      );
      return;
    }

    const items = (res.data ?? []) as ApplicationClientItem[];
    const total = res.meta?.total ?? items.length;
    this.total.set(total);

    if (items.length === 0 && total > 0 && this.page() > 1) {
      this.page.set(Math.max(1, Math.ceil(total / this.pageSize())));
      return;
    }

    this.rows.set(
      items.map((c) => ({
        id: c.id,
        clientName: c.clinetName,
        applicationName: c.applicationName || c.applicationId,
        ipAllowlist: c.ipAllowlist ?? [],
        strictHttpStatus: !!c.strictHttpStatus,
        requireAssertion: !!c.requireAssertion,
        trustForwardedContext: !!(c.trustForwardedContext ?? c.trustForwardHeader),
        isActive: c.isActive ?? null,
        created: c.createdAt ? dateFmt.format(new Date(c.createdAt)) : '—',
        lastUsed: c.lastUsedAt ? dateTimeFmt.format(new Date(c.lastUsedAt)) : 'Never',
      })),
    );
  }

  // ---- paging / search ----
  protected prev(): void {
    if (this.canPrev()) this.page.update((p) => p - 1);
  }
  protected next(): void {
    if (this.canNext()) this.page.update((p) => p + 1);
  }
  protected setPageSize(value: string): void {
    this.pageSize.set(Number(value));
    this.page.set(1);
  }
  protected reload(): void {
    this.reloadTick.update((t) => t + 1);
  }
  protected clearSearch(): void {
    this.filterModel.set({ search: '', filter: '' });
  }

  // ---- actions menu ----
  protected toggleMenu(row: ClientRow, event: Event): void {
    event.stopPropagation();
    if (this.menu()?.row.id === row.id) {
      this.menu.set(null);
      return;
    }
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    this.menu.set({ row, top: rect.bottom + 4, right: window.innerWidth - rect.right });
  }

  @HostListener('document:click')
  @HostListener('window:resize')
  @HostListener('window:scroll')
  protected closeMenu(): void {
    if (this.menu()) this.menu.set(null);
  }

  @HostListener('document:keydown.escape')
  protected onEscape(): void {
    if (this.busy()) return;
    this.menu.set(null);
    this.confirm.set(null);
    this.settingsRow.set(null);
    this.closeSummary();
    // The one-time key panels are deliberately NOT closed by Escape.
  }

  // ---- view summary ----
  protected openSummary(row: ClientRow): void {
    this.menu.set(null);
    this.summaryRow.set(row);
    this.loadSummary();
  }

  protected loadSummary(): void {
    const row = this.summaryRow();
    if (!row) return;

    this.summarySub?.unsubscribe();
    this.summary.set(null);
    this.summaryError.set(null);
    this.summaryLoading.set(true);

    this.summarySub = this.service
      .getSummary(row.clientName)
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        catchError(toErrorResponse),
        finalize(() => this.summaryLoading.set(false)),
      )
      .subscribe((response) => {
        // Accept either { data: {...} } or the bare summary object
        const body = response as any;
        const s = body?.data ?? body;
        if (s && typeof s.clientId === 'string') {
          this.summary.set(s as ClientSummary);
        } else {
          this.summaryError.set(
            (response as ErrorResponse).message ?? 'Could not load the summary.',
          );
        }
      });
  }

  protected closeSummary(): void {
    if (!this.summaryRow()) return;
    this.summarySub?.unsubscribe();
    this.summaryRow.set(null);
    this.summary.set(null);
    this.summaryError.set(null);
    this.summaryLoading.set(false);
  }

  // ---- change settings ----
  protected openSettings(row: ClientRow): void {
    this.menu.set(null);
    this.settingsModel.set({
      ipAllowlist: row.ipAllowlist.join('\n'),
      trustForwardedContext: row.trustForwardedContext,
      strictHttpStatus: row.strictHttpStatus,
      requireAssertion: row.requireAssertion,
      isActive: row.isActive ?? true,
    });
    this.settingsError.set(null);
    this.ipError.set(null);
    this.settingsRow.set(row);
  }

  protected closeSettings(): void {
    if (!this.busy()) this.settingsRow.set(null);
  }

  protected saveSettings(event: Event): void {
    event.preventDefault();
    const row = this.settingsRow();
    if (!row || this.busy()) return;

    const m = this.settingsModel();
    const ips = parseAllowlist(m.ipAllowlist);
    const invalid = ips.filter((ip) => !IP_ENTRY.test(ip));
    if (invalid.length > 0) {
      this.ipError.set(`Invalid IP address: ${invalid.join(', ')}`);
      return;
    }
    this.ipError.set(null);

    const payload: UpdateClientSettingsPayload = {
      ipAllowlist: ips,
      trustForwardedContext: m.trustForwardedContext,
      strictHttpStatus: m.strictHttpStatus,
      requireAssertion: m.requireAssertion,
      isActive: m.isActive,
    };

    this.settingsError.set(null);
    this.busy.set(true);
    this.service
      .updateSettings(row.clientName, payload)
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        catchError(toErrorResponse),
        finalize(() => this.busy.set(false)),
      )
      .subscribe((response) => {
        if (!isSuccessResponse(response)) {
          this.settingsError.set(
            (response as ErrorResponse).message ?? 'Could not update the settings.',
          );
          return;
        }
        this.settingsRow.set(null);
        this.notice.set({
          kind: 'success',
          text: (response as ActionResponse).message ?? 'Settings updated',
        });
        this.reload();
      });
  }

  // ---- promote / rotate / cancel rotation ----
  protected askConfirm(type: ClientAction, row: ClientRow): void {
    this.menu.set(null);
    this.confirmError.set(null);
    this.confirm.set({ type, row });
  }

  protected closeConfirm(): void {
    if (!this.busy()) this.confirm.set(null);
  }

  protected runAction(): void {
    const c = this.confirm();
    if (!c || this.busy()) return;

    const payload = { clientId: c.row.clientName };
    const call$ =
      c.type === 'promote'
        ? this.service.promote(payload)
        : c.type === 'rotate'
          ? this.service.rotate(payload)
          : this.service.cancelRotation(payload);

    this.confirmError.set(null);
    this.busy.set(true);
    call$
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        catchError(toErrorResponse),
        finalize(() => this.busy.set(false)),
      )
      .subscribe((response) => {
        if (!isSuccessResponse(response)) {
          this.confirmError.set(
            (response as ErrorResponse).message ?? 'The request failed. Please try again.',
          );
          return;
        }
        this.confirm.set(null);

        const res = response as ActionResponse;
        if (c.type === 'rotate' && res.data?.key) {
          // Shown once; the backend cannot return it again.
          this.keyCopied.set(false);
          this.newKey.set({
            clientId: res.data.clientId ?? c.row.clientName,
            key: res.data.key,
            message: res.message ?? ACTION_TEXT.rotate.done,
          });
        } else {
          this.notice.set({ kind: 'success', text: res.message ?? ACTION_TEXT[c.type].done });
        }
        this.reload();
      });
  }

  protected async copyNewKey(): Promise<void> {
    const k = this.newKey()?.key;
    if (!k) return;
    try {
      await navigator.clipboard.writeText(k);
      this.keyCopied.set(true);
      setTimeout(() => this.keyCopied.set(false), 2000);
    } catch {
      this.keyCopied.set(false); // clipboard blocked (e.g. non-HTTPS page or denied permission)
    }
  }

  protected dismissKey(): void {
    this.newKey.set(null); // drop the key from memory
  }

  // ---- set public key ----
  protected async setPublicKey(row: ClientRow): Promise<void> {
    this.menu.set(null);
    if (this.busy()) return;
    this.busy.set(true);

    let keys: { jwk: PublicJwk; privateKeyPem: string };
    try {
      keys = await generateAssertionKeyPair();
    } catch {
      this.busy.set(false);
      this.notice.set({
        kind: 'error',
        text: 'Could not generate a key pair. This needs HTTPS or localhost.',
      });
      return;
    }

    const payload: SetPublicKeyPayload = { jwk: keys.jwk };

    this.service
      .setPublicKey(row.clientName, payload)
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        catchError(toErrorResponse),
        finalize(() => this.busy.set(false)),
      )
      .subscribe((response) => {
        if (!isSuccessResponse(response)) {
          // Nothing was registered, so the generated keys are simply discarded
          this.notice.set({
            kind: 'error',
            text: (response as ErrorResponse).message ?? 'Could not register the public key.',
          });
          return;
        }
        this.pairCopied.set(null);
        this.keyPair.set({
          clientId: row.clientName,
          message: (response as ActionResponse).message ?? 'Public key registered',
          privateKeyPem: keys.privateKeyPem,
          payloadJson: JSON.stringify(payload, null, 2),
        });
        this.reload();
      });
  }

  protected async copyPair(part: 'pem' | 'jwk'): Promise<void> {
    const kp = this.keyPair();
    if (!kp) return;
    try {
      await navigator.clipboard.writeText(part === 'pem' ? kp.privateKeyPem : kp.payloadJson);
      this.pairCopied.set(part);
      setTimeout(() => {
        if (this.pairCopied() === part) this.pairCopied.set(null);
      }, 2000);
    } catch {
      this.pairCopied.set(null);
    }
  }

  protected downloadPem(): void {
    const kp = this.keyPair();
    if (!kp) return;
    const url = URL.createObjectURL(
      new Blob([kp.privateKeyPem], { type: 'application/x-pem-file' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = 'client-assertion-private.pem';
    a.click();
    URL.revokeObjectURL(url);
  }

  protected dismissKeyPair(): void {
    this.keyPair.set(null); // drop the private key from memory
    this.pairCopied.set(null);
  }

  protected dismissNotice(): void {
    this.notice.set(null);
  }

  // ---- copy client id ----
  protected async copyClientName(row: ClientRow): Promise<void> {
    try {
      await navigator.clipboard.writeText(row.clientName);
      this.copiedId.set(row.id);
      setTimeout(() => {
        if (this.copiedId() === row.id) this.copiedId.set(null);
      }, 2000);
    } catch {
      this.copiedId.set(null);
    }
  }
}

import { HttpErrorResponse } from '@angular/common/http';
import { Component, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { form, FormField, required, submit } from '@angular/forms/signals';
import { catchError, of, finalize } from 'rxjs';
import { CreateApplicationClientPayload } from '../../constants/model';
import { ErrorResponse } from '../../constants/response.model';
import { toErrorResponse, isSuccessResponse } from '../../constants/schema';
import { ApplicationClientService } from '../../services/application-client/application-client-service';
import { ApplicationService } from '../../services/application/application-service';
import { Router, RouterLink } from '@angular/router';
import { PageLoader } from '../../shared/page-loader';
import { PageHeader } from '../../shared/page-header';
import { LoadingButton } from '../../shared/loading-button';

interface ApplicationOption {
  id: string;
  name: string;
}

/** Form state. The allowlist is edited as text (one entry per line or comma-separated). */
interface ClientFormModel {
  clientId: string;
  applicationId: string;
  description: string;
  ipAllowlist: string;
}

/** Shape of `data` in the 201 response. */
interface CreatedClient {
  applicationId: string;
  clientId: string;
  name: string;
  key: string;
}

// Loose check for IPv4, IPv6 and CIDR entries (e.g. 10.0.0.1, 10.0.0.0/24, ::1, 2001:db8::/32).
// The backend should still do the strict validation.
const IP_ENTRY = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-fA-F:]+:[0-9a-fA-F:.]*)(?:\/\d{1,3})?$/;

function parseAllowlist(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}

@Component({
  selector: 'app-application-client-form',
  imports: [PageLoader, PageHeader, LoadingButton, FormField, RouterLink],
  templateUrl: './application-client-form.html',
  styleUrl: './application-client-form.css',
})
export class ApplicationClientForm implements OnInit {
  private readonly service = inject(ApplicationClientService);
  private readonly applications = inject(ApplicationService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly router = inject(Router);

  protected readonly loading = signal(false);
  protected readonly loadingApplications = signal(false);
  protected readonly submitError = signal<string | null>(null);
  protected readonly ipError = signal<string | null>(null);
  protected readonly applicationOptions = signal<ApplicationOption[]>([]);

  /** Returned once by the backend right after creation; it cannot be retrieved again. */
  protected readonly created = signal<CreatedClient | null>(null);
  protected readonly createdMessage = signal<string | null>(null);
  protected readonly copied = signal(false);

  private readonly model = signal<ClientFormModel>({
    clientId: '',
    applicationId: '',
    description: '',
    ipAllowlist: '',
  });

  protected readonly f = form(this.model, (p) => {
    required(p.clientId, { message: 'Client ID is required.' });
    required(p.applicationId, { message: 'Application is required.' });
  });

  ngOnInit(): void {
    this.loadApplications();
  }

  private loadApplications(): void {
    this.loadingApplications.set(true);
    // Assumes ApplicationService has a getAll() returning { statusCode, data: [{ id, name }] }.
    // Adjust to whatever your service exposes (or use its search with a large pageSize).
    this.applications
      .getAll()
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        catchError((err: HttpErrorResponse) =>
          of<ErrorResponse>({
            statusCode: err.status || 500,
            message: err.error?.message ?? 'Could not load applications.',
            error: err.error,
          }),
        ),
        finalize(() => this.loadingApplications.set(false)),
      )
      .subscribe((response: any) => {
        if (response?.statusCode === 200) {
          this.applicationOptions.set(response.data ?? []);
        } else {
          this.submitError.set(response?.message ?? 'Could not load applications.');
        }
      });
  }

  protected save(event: Event): void {
    event.preventDefault();

    submit(this.f, async () => {
      const { clientId, applicationId, description, ipAllowlist } = this.model();

      const ips = parseAllowlist(ipAllowlist);
      const invalid = ips.filter((ip) => !IP_ENTRY.test(ip));
      if (invalid.length > 0) {
        this.ipError.set(`Invalid IP address: ${invalid.join(', ')}`);
        return;
      }
      this.ipError.set(null);

      const payload: CreateApplicationClientPayload = {
        clientId: clientId.trim(),
        applicationId,
        description: description.trim(),
        ipAllowlist: ips,
      };

      this.submitError.set(null);
      this.loading.set(true);

      this.service
        .create(payload)
        .pipe(
          takeUntilDestroyed(this.destroyRef),
          catchError(toErrorResponse),
          finalize(() => this.loading.set(false)),
        )
        .subscribe((response) => {
          if (!isSuccessResponse(response)) {
            this.submitError.set(
              (response as ErrorResponse).message ?? 'Could not create the client.',
            );
            return;
          }

          const res = response as { message?: string; data?: CreatedClient };
          if (res.data?.key) {
            // Shown once; the backend cannot return it again.
            this.createdMessage.set(res.message ?? null);
            this.created.set(res.data);
          } else {
            this.router.navigate(['application-clients']);
          }
        });
    });
  }

  protected async copyKey(): Promise<void> {
    const key = this.created()?.key;
    if (!key) return;
    try {
      await navigator.clipboard.writeText(key);
      this.copied.set(true);
      setTimeout(() => this.copied.set(false), 2000);
    } catch {
      this.copied.set(false); // clipboard blocked (e.g. non-HTTPS page or denied permission)
    }
  }

  protected done(): void {
    this.created.set(null); // drop the key from memory
    this.createdMessage.set(null);
    this.router.navigate(['application-clients']);
  }
}

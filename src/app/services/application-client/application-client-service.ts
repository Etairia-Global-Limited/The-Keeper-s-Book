import { inject, Injectable } from '@angular/core';
import { SharedHttpService } from '../common/shared-http';
import { Observable } from 'rxjs';
import {
  ClientIdPayload,
  CreateApplicationClientPayload,
  SearchPayload,
  SetPublicKeyPayload,
  UpdateClientSettingsPayload,
} from '../../constants/model';
import { SuccessResponse, ErrorResponse, PaginatedResponse } from '../../constants/response.model';
import { CLIENT } from '../../constants/url.constants';

@Injectable({
  providedIn: 'root',
})
export class ApplicationClientService {
  private service = inject(SharedHttpService);

  create(payload: CreateApplicationClientPayload): Observable<SuccessResponse | ErrorResponse> {
    return this.service.encryptedPost<SuccessResponse | ErrorResponse>(`${CLIENT}create`, payload);
  }

  search(payload: SearchPayload): Observable<PaginatedResponse<any> | ErrorResponse> {
    return this.service.encryptedPost<PaginatedResponse<any> | ErrorResponse>(
      `${CLIENT}search`,
      payload,
    );
  }

  rotate(payload: ClientIdPayload): Observable<SuccessResponse | ErrorResponse> {
    return this.service.encryptedPost<SuccessResponse | ErrorResponse>(
      `${CLIENT}${payload.clientId}/rotate`,
      {},
    );
  }

  promote(payload: ClientIdPayload): Observable<SuccessResponse | ErrorResponse> {
    return this.service.encryptedPost<SuccessResponse | ErrorResponse>(
      `${CLIENT}${payload.clientId}/promote`,
      {},
    );
  }

  cancelRotation(payload: ClientIdPayload): Observable<SuccessResponse | ErrorResponse> {
    return this.service.encryptedPost<SuccessResponse | ErrorResponse>(
      `${CLIENT}${payload.clientId}/cancel-rotation`,
      {},
    );
  }

  getSummary(id: string): Observable<SuccessResponse | ErrorResponse> {
    return this.service.encryptedGet<SuccessResponse | ErrorResponse>(`${CLIENT}${id}`);
  }

  setPublicKey(id: string, dto: SetPublicKeyPayload): Observable<SuccessResponse | ErrorResponse> {
    return this.service.encryptedPut<SuccessResponse | ErrorResponse>(
      `${CLIENT}${id}/public-key`,
      dto,
    );
  }

  updateSettings(
    id: string,
    dto: UpdateClientSettingsPayload,
  ): Observable<SuccessResponse | ErrorResponse> {
    return this.service.encryptedPatch<SuccessResponse | ErrorResponse>(
      `${CLIENT}${id}/settings`,
      dto,
    );
  }
}

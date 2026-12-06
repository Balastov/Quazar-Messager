package ru.quazarmsg.app;

import android.os.Build;

import androidx.core.content.ContextCompat;
import androidx.credentials.CreateCredentialResponse;
import androidx.credentials.CreatePublicKeyCredentialRequest;
import androidx.credentials.CreatePublicKeyCredentialResponse;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.GetPublicKeyCredentialOption;
import androidx.credentials.PublicKeyCredential;
import androidx.credentials.exceptions.CreateCredentialCancellationException;
import androidx.credentials.exceptions.CreateCredentialException;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.NoCredentialException;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Ключи доступа (passkeys) для сайта внутри приложения: WebView сам WebAuthn не умеет, поэтому сайт
 * передаёт сюда запрос в формате WebAuthn JSON, а системный Credential Manager показывает Face/отпечаток
 * и возвращает ответ тем же JSON. Домен quazar-msg.ru подтверждён в /.well-known/assetlinks.json
 * (get_login_creds), сервер принимает origin вида android:apk-key-hash:… этой подписи.
 *
 * Ошибки: code "cancelled" — человек закрыл окно; "none" — ключей Quazar на телефоне нет;
 * остальное — тип исключения Credential Manager.
 */
@CapacitorPlugin(name = "QuazarPasskeys")
public class PasskeyPlugin extends Plugin {

    @PluginMethod
    public void available(PluginCall call) {
        JSObject result = new JSObject();
        // Ключи доступа в Google Password Manager — с Android 9.
        result.put("available", Build.VERSION.SDK_INT >= Build.VERSION_CODES.P);
        call.resolve(result);
    }

    @PluginMethod
    public void create(PluginCall call) {
        String json = call.getString("requestJson", "");
        if (json == null || json.isEmpty() || getActivity() == null) {
            call.reject("bad request", "bad");
            return;
        }
        CredentialManager manager = CredentialManager.create(getContext());
        manager.createCredentialAsync(getActivity(), new CreatePublicKeyCredentialRequest(json), null,
                ContextCompat.getMainExecutor(getContext()),
                new CredentialManagerCallback<CreateCredentialResponse, CreateCredentialException>() {
                    @Override
                    public void onResult(CreateCredentialResponse response) {
                        if (!(response instanceof CreatePublicKeyCredentialResponse)) {
                            call.reject("unexpected response", "bad");
                            return;
                        }
                        JSObject result = new JSObject();
                        result.put("responseJson", ((CreatePublicKeyCredentialResponse) response).getRegistrationResponseJson());
                        call.resolve(result);
                    }

                    @Override
                    public void onError(CreateCredentialException e) {
                        if (e instanceof CreateCredentialCancellationException) call.reject("cancelled", "cancelled");
                        else call.reject(String.valueOf(e.getMessage()), e.getType());
                    }
                });
    }

    @PluginMethod
    public void get(PluginCall call) {
        String json = call.getString("requestJson", "");
        if (json == null || json.isEmpty() || getActivity() == null) {
            call.reject("bad request", "bad");
            return;
        }
        GetCredentialRequest request = new GetCredentialRequest.Builder()
                .addCredentialOption(new GetPublicKeyCredentialOption(json))
                .build();
        CredentialManager manager = CredentialManager.create(getContext());
        manager.getCredentialAsync(getActivity(), request, null, ContextCompat.getMainExecutor(getContext()),
                new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                    @Override
                    public void onResult(GetCredentialResponse response) {
                        Credential credential = response.getCredential();
                        if (!(credential instanceof PublicKeyCredential)) {
                            call.reject("unexpected credential", "bad");
                            return;
                        }
                        JSObject result = new JSObject();
                        result.put("responseJson", ((PublicKeyCredential) credential).getAuthenticationResponseJson());
                        call.resolve(result);
                    }

                    @Override
                    public void onError(GetCredentialException e) {
                        if (e instanceof GetCredentialCancellationException) call.reject("cancelled", "cancelled");
                        else if (e instanceof NoCredentialException) call.reject("no passkeys", "none");
                        else call.reject(String.valueOf(e.getMessage()), e.getType());
                    }
                });
    }
}

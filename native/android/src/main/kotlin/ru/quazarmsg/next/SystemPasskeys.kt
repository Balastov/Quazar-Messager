package ru.quazarmsg.next

import android.app.Activity
import androidx.credentials.CreatePublicKeyCredentialRequest
import androidx.credentials.CreatePublicKeyCredentialResponse
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.CreateCredentialCancellationException
import androidx.credentials.exceptions.CreateCredentialException
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.NoCredentialException
import androidx.credentials.exceptions.domerrors.InvalidStateError
import androidx.credentials.exceptions.publickeycredential.CreatePublicKeyCredentialDomException
import ru.quazarmsg.core.chat.PasskeyCancelled
import ru.quazarmsg.core.chat.PasskeyDevice
import ru.quazarmsg.core.chat.PasskeyException

/**
 * Окно Android «подтвердите отпечатком» (Credential Manager). К ключам quazar-msg.ru нас пускает
 * /.well-known/assetlinks.json на сайте: там название этого приложения и отпечаток его подписи.
 */
class SystemPasskeys(private val activity: Activity) : PasskeyDevice {
    private val manager = CredentialManager.create(activity)

    override suspend fun create(request: String): String = try {
        (manager.createCredential(activity, CreatePublicKeyCredentialRequest(request)) as CreatePublicKeyCredentialResponse).registrationResponseJson
    } catch (_: CreateCredentialCancellationException) { throw PasskeyCancelled() } catch (e: CreateCredentialException) {
        throw PasskeyException(
            if ((e as? CreatePublicKeyCredentialDomException)?.domError is InvalidStateError) "На этом телефоне ключ доступа уже есть"
            else "Телефон не смог создать ключ доступа. Проверьте, что включена блокировка экрана и выполнен вход в аккаунт Google", e,
        )
    }

    override suspend fun get(request: String): String = try {
        (manager.getCredential(activity, GetCredentialRequest(listOf(GetPublicKeyCredentialOption(request)))).credential as? PublicKeyCredential)?.authenticationResponseJson
            ?: throw PasskeyException("Телефон ответил непонятно. Попробуйте ещё раз")
    } catch (_: GetCredentialCancellationException) { throw PasskeyCancelled() }
    catch (e: NoCredentialException) { throw PasskeyException("На этом телефоне нет ключа доступа Quazar", e) }
    catch (e: GetCredentialException) { throw PasskeyException("Телефон не смог открыть ключ доступа. Попробуйте ещё раз", e) }
}

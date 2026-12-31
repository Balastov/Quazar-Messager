import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { useAuthStore } from "./store/auth";
import AuthPage from "./pages/AuthPage";
import MessengerPage from "./pages/MessengerPage";
import GuestPage from "./pages/GuestPage";
import PersonPage from "./pages/PersonPage";
import GetAppPage from "./pages/GetAppPage";
import HelpPage from "./pages/HelpPage";
import YandexAuthPage from "./pages/YandexAuthPage";
import DesktopPasskeyPage from "./pages/DesktopPasskeyPage";
import PasskeyReturnPage from "./pages/PasskeyReturnPage";
import DeviceConnectPage from "./pages/DeviceConnectPage";
import OAuthAuthorizePage from "./pages/OAuthAuthorizePage";
import AgentAuthorizePage from "./pages/AgentAuthorizePage";
import { pathAfterLogin } from "./auth/returnAfterLogin";

function PrivateRoute({ children }: { children: React.ReactNode }) {
  const token = useAuthStore((s) => s.token);
  return token ? <>{children}</> : <Navigate to="/auth" replace />;
}

function PublicRoute({ children }: { children: React.ReactNode }) {
  const token = useAuthStore((s) => s.token);
  return token ? <Navigate to={pathAfterLogin()} replace /> : <>{children}</>;
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route
          path="/auth"
          element={
            <PublicRoute>
              <AuthPage />
            </PublicRoute>
          }
        />
        {/* Возврат из Яндекса: и вход, и привязка к уже открытому аккаунту. */}
        <Route path="/auth/yandex" element={<YandexAuthPage />} />
        <Route path="/auth/bitrix24" element={<YandexAuthPage provider="bitrix24" />} />
        {/* Ключ доступа для приложения на компьютере: подтверждение в браузере и возврат кода в приложение. */}
        <Route path="/passkey-desktop" element={<DesktopPasskeyPage />} />
        <Route path="/auth/passkey" element={<PasskeyReturnPage />} />
        <Route path="/connect" element={<DeviceConnectPage />} />
        {/* «Войти в Padma через Квазар»: вход, подтверждение телефона, «Продолжить» (docs/PADMA-SSO.md). */}
        <Route path="/oauth/authorize" element={<OAuthAuthorizePage />} />
        {/* ChatGPT, Claude и другие подключают Quazar как коннектор: выбор Звёзд и прав, «Разрешить». */}
        <Route path="/oauth/agent" element={<AgentAuthorizePage />} />
        {/* Гость по ссылке в комнату — без входа в аккаунт. */}
        <Route path="/guest/:code" element={<GuestPage />} />
        {/* Личная ссылка ученика «Путеводной»: его Комната, переписка и Очередь — тоже без аккаунта. */}
        <Route path="/visit/:code" element={<PersonPage />} />
        {/* Справка — открытая: ссылку на статью можно отправить тому, кто ещё не вошёл. */}
        {/* Сюда ведут QR-коды «Quazar на телефон»: скачать для Android, поставить на iPhone. */}
        <Route path="/get/:os?" element={<GetAppPage />} />
        <Route path="/help" element={<HelpPage />} />
        <Route path="/help/:article" element={<HelpPage />} />
        <Route
          path="/*"
          element={
            <PrivateRoute>
              <MessengerPage />
            </PrivateRoute>
          }
        />
      </Routes>
    </BrowserRouter>
  );
}

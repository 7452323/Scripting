import {
  Button,
  HStack,
  Navigation,
  NavigationStack,
  Picker,
  ProgressView,
  Spacer,
  Text,
  TextField,
  VStack,
  WebView,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "scripting"
import { moduleManager } from "./moduleManager"

interface AccountStatusInfo {
  loggedIn: boolean
  name: string
  captcha?: string
  guest?: boolean
  registerUrl?: string
}

interface SliderCaptchaData {
  id: string
  backgroundImage: string
  templateImage: string
  backgroundWidth: number
  backgroundHeight: number
  templateWidth: number
  templateHeight: number
}

interface CaptchaTrackPayload {
  bgImageWidth: number
  bgImageHeight: number
  templateImageWidth: number
  templateImageHeight: number
  startTime: number
  stopTime: number
  trackList: Array<{ x: number; y: number; type: "down" | "move" | "up"; t: number }>
}

function randomGuestCredentials(): { identifier: string; password: string } {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789"
  let suffix = ""
  for (let i = 0; i < 8; i++) {
    suffix += chars[Math.floor(Math.random() * chars.length)]
  }
  return {
    identifier: `xg_${suffix}`,
    password: `Xg${suffix}99`,
  }
}

function buildSliderHtml(captcha: SliderCaptchaData): string {
  const payload = JSON.stringify({
    bgSrc: captcha.backgroundImage,
    tplSrc: captcha.templateImage,
    bgW: captcha.backgroundWidth,
    bgH: captcha.backgroundHeight,
    tplW: captcha.templateWidth,
    tplH: captcha.templateHeight,
  }).replace(/</g, "\\u003c")

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no" />
<style>
  :root {
    --bg: #f5f5f7;
    --card: #ffffff;
    --track: #e5e7eb;
    --fill: rgba(0, 122, 255, 0.16);
    --thumb: #007aff;
    --text: #6b7280;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #1c1c1e;
      --card: #2c2c2e;
      --track: #3a3a3c;
      --fill: rgba(10, 132, 255, 0.24);
      --thumb: #0a84ff;
      --text: #a1a1aa;
    }
  }
  * { box-sizing: border-box; user-select: none; -webkit-user-select: none; }
  html, body {
    margin: 0;
    padding: 0;
    background: var(--bg);
    font-family: -apple-system, BlinkMacSystemFont, sans-serif;
    overflow: hidden;
  }
  .wrap {
    width: 100%;
    padding: 8px 0 4px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
  }
  .stage {
    position: relative;
    border-radius: 10px;
    overflow: hidden;
    background: var(--card);
    touch-action: none;
  }
  .stage img {
    display: block;
    pointer-events: none;
    -webkit-user-drag: none;
  }
  #tpl {
    position: absolute;
    left: 0;
    top: 0;
  }
  .bar {
    position: relative;
    height: 44px;
    border-radius: 22px;
    background: var(--track);
    overflow: hidden;
    touch-action: none;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .fill {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 0;
    background: var(--fill);
    pointer-events: none;
  }
  .hint {
    font-size: 13px;
    color: var(--text);
    pointer-events: none;
  }
  .thumb {
    position: absolute;
    left: 0;
    top: 0;
    height: 44px;
    border-radius: 22px;
    background: var(--thumb);
    color: #fff;
    font-size: 18px;
    font-weight: 600;
    display: flex;
    align-items: center;
    justify-content: center;
    box-shadow: 0 2px 8px rgba(0,0,0,0.22);
    cursor: grab;
  }
</style>
</head>
<body>
<div class="wrap">
  <div class="stage" id="stage">
    <img id="bg" alt="" />
    <img id="tpl" alt="" />
  </div>
  <div class="bar" id="bar">
    <div class="fill" id="fill"></div>
    <span class="hint" id="hint">向右拖动滑块完成拼图</span>
    <div class="thumb" id="thumb">→</div>
  </div>
</div>
<script>
(function() {
  var cfg = ${payload};
  var maxW = Math.min(320, Math.max(240, window.innerWidth - 16));
  var scale = maxW / cfg.bgW;
  var bgW = Math.round(maxW);
  var bgH = Math.round(cfg.bgH * scale);
  var tplW = Math.round(cfg.tplW * scale);
  var tplH = Math.round(cfg.tplH * scale);
  var limit = Math.max(10, bgW - tplW);

  var stage = document.getElementById('stage');
  var bg = document.getElementById('bg');
  var tpl = document.getElementById('tpl');
  var bar = document.getElementById('bar');
  var fill = document.getElementById('fill');
  var thumb = document.getElementById('thumb');
  var hint = document.getElementById('hint');

  stage.style.width = bgW + 'px';
  stage.style.height = bgH + 'px';
  bg.style.width = bgW + 'px';
  bg.style.height = bgH + 'px';
  bg.src = cfg.bgSrc;

  tpl.style.width = tplW + 'px';
  tpl.style.height = tplH + 'px';
  tpl.src = cfg.tplSrc;

  bar.style.width = bgW + 'px';
  thumb.style.width = tplW + 'px';

  var active = false;
  var startX = 0;
  var startY = 0;
  var startTime = 0;
  var offsetX = 0;
  var points = [];

  function setOffset(x) {
    offsetX = Math.max(0, Math.min(limit, x));
    tpl.style.left = offsetX + 'px';
    thumb.style.left = offsetX + 'px';
    fill.style.width = (offsetX + tplW * 0.5) + 'px';
  }

  function pushPoint(type, clientX, clientY) {
    var dx = Math.round(Math.max(0, Math.min(limit, clientX - startX)));
    var dy = Math.round(clientY - startY);
    var t = Math.max(0, Date.now() - startTime);
    if (points.length < 4000 || type === 'up') {
      points.push({ x: dx, y: dy, type: type, t: t });
    }
    setOffset(dx);
  }

  function onDown(e) {
    if (active) return;
    active = true;
    startX = e.clientX;
    startY = e.clientY;
    startTime = Date.now();
    points = [];
    hint.style.opacity = '0';
    if (e.target && e.target.setPointerCapture) {
      try { e.target.setPointerCapture(e.pointerId); } catch (_) {}
    }
    pushPoint('down', e.clientX, e.clientY);
  }

  function onMove(e) {
    if (!active) return;
    pushPoint('move', e.clientX, e.clientY);
  }

  function onUp(e) {
    if (!active) return;
    active = false;
    pushPoint('up', e.clientX, e.clientY);
    if (offsetX < 4 || points.length < 2) {
      setOffset(0);
      hint.style.opacity = '1';
      return;
    }
    var payload = {
      bgImageWidth: bgW,
      bgImageHeight: bgH,
      templateImageWidth: tplW,
      templateImageHeight: tplH,
      startTime: startTime,
      stopTime: Date.now(),
      trackList: points
    };
    if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.captchaTrack) {
      window.webkit.messageHandlers.captchaTrack.postMessage(payload);
    }
  }

  function onCancel() {
    if (!active) return;
    active = false;
    setOffset(0);
    hint.style.opacity = '1';
  }

  thumb.addEventListener('pointerdown', onDown);
  thumb.addEventListener('pointermove', onMove);
  thumb.addEventListener('pointerup', onUp);
  thumb.addEventListener('pointercancel', onCancel);
  tpl.addEventListener('pointerdown', onDown);
  tpl.addEventListener('pointermove', onMove);
  tpl.addEventListener('pointerup', onUp);
  tpl.addEventListener('pointercancel', onCancel);
})();
</script>
</body>
</html>`
}

export interface AccountLoginViewProps {
  sourceId: string
  sourceName: string
  onResult: (loggedIn: boolean) => void
}

export function AccountLoginView({ sourceId, sourceName, onResult }: AccountLoginViewProps) {
  const dismiss = Navigation.useDismiss()
  const finishedRef = useRef(false)
  const wvController = useMemo(() => new WebViewController({ ephemeral: true }), [])

  const [status, setStatus] = useState<AccountStatusInfo | null>(null)
  const [mode, setMode] = useState<"guest" | "login">("guest")
  const [identifier, setIdentifier] = useState("")
  const [password, setPassword] = useState("")
  const [verifying, setVerifying] = useState(false)
  const [captcha, setCaptcha] = useState<SliderCaptchaData | null>(null)
  const [busy, setBusy] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [guestCreds, setGuestCreds] = useState(() => randomGuestCredentials())

  const submitTrackRef = useRef<(track: CaptchaTrackPayload) => void>(() => {})

  const finish = (loggedIn: boolean) => {
    if (finishedRef.current) return
    finishedRef.current = true
    onResult(loggedIn)
    dismiss()
  }

  useEffect(() => {
    let cancelled = false
    void wvController
      .addScriptMessageHandler("captchaTrack", (track: CaptchaTrackPayload) => {
        submitTrackRef.current(track)
      })
      .catch(() => {})

    async function loadStatus() {
      try {
        const res = (await moduleManager.accountCommand<AccountStatusInfo>(sourceId, "")) || {
          loggedIn: false,
          name: "",
        }
        if (cancelled) return
        setStatus(res)
        if (!res.guest) setMode("login")
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : String(err))
          setStatus({ loggedIn: false, name: "", guest: true })
        }
      }
    }
    void loadStatus()

    return () => {
      cancelled = true
      if (!finishedRef.current) {
        finishedRef.current = true
        onResult(false)
      }
      try {
        wvController.dispose()
      } catch {}
    }
  }, [sourceId])

  const loadCaptcha = async (scene: "login" | "register") => {
    setCaptcha(null)
    setErrorMsg(null)
    try {
      const cap = await moduleManager.accountCommand<SliderCaptchaData>(sourceId, "captcha", { scene })
      setCaptcha(cap)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    }
  }

  useEffect(() => {
    if (!verifying || !captcha) return
    void wvController
      .loadHTML(buildSliderHtml(captcha), status?.registerUrl || "https://www.sorani.net/")
      .catch(() => false)
  }, [verifying, captcha?.id])

  const startGuestVerify = async () => {
    const creds = randomGuestCredentials()
    setGuestCreds(creds)
    setMode("guest")
    setVerifying(true)
    await loadCaptcha("register")
  }

  const startLoginVerify = async () => {
    if (!identifier.trim() || !password) {
      setErrorMsg("请输入用户名或邮箱和密码")
      return
    }
    setVerifying(true)
    await loadCaptcha("login")
  }

  const handleTrackSubmit = async (track: CaptchaTrackPayload) => {
    if (!captcha || busy) return
    setBusy(true)
    setErrorMsg(null)
    const scene = mode === "guest" ? "register" : "login"
    try {
      const payload =
        mode === "guest"
          ? {
              identifier: guestCreds.identifier,
              password: guestCreds.password,
              captchaId: captcha.id,
              track,
            }
          : {
              identifier: identifier.trim(),
              password,
              captchaId: captcha.id,
              track,
            }
      const res = await moduleManager.accountCommand<{ loggedIn?: boolean; registered?: boolean; name?: string }>(
        sourceId,
        scene,
        payload
      )
      if (res?.loggedIn) {
        finish(true)
        return
      }
      if (mode === "guest" && res?.registered) {
        setIdentifier(guestCreds.identifier)
        setPassword(guestCreds.password)
        setMode("login")
        setErrorMsg("游客账号已注册，请完成登录滑块验证")
        await loadCaptcha("login")
        setBusy(false)
        return
      }
      setErrorMsg("未能完成登录，请重试")
      await loadCaptcha(scene)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorMsg(msg)
      if (msg.includes("安全验证")) {
        await loadCaptcha(scene)
      } else {
        setVerifying(false)
      }
    } finally {
      setBusy(false)
    }
  }

  submitTrackRef.current = (track: CaptchaTrackPayload) => {
    void handleTrackSubmit(track)
  }

  const handleLogout = async () => {
    setBusy(true)
    setErrorMsg(null)
    try {
      await moduleManager.accountCommand(sourceId, "logout")
      const next = await moduleManager.accountCommand<AccountStatusInfo>(sourceId, "")
      setStatus(next)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <NavigationStack>
      <VStack
        alignment="leading"
        spacing={16}
        padding={16}
        navigationTitle={`${sourceName}账号`}
        navigationBarTitleDisplayMode="inline"
        toolbar={{
          cancellationAction: (
            <Button
              title={verifying ? "返回" : "关闭"}
              disabled={busy}
              action={() => {
                if (verifying) {
                  setVerifying(false)
                  setErrorMsg(null)
                } else {
                  finish(!!status?.loggedIn)
                }
              }}
            />
          ),
          primaryAction: verifying ? (
            <Button
              title="换一张"
              disabled={busy}
              action={() => void loadCaptcha(mode === "guest" ? "register" : "login")}
            />
          ) : undefined,
        }}
      >
        {!status ? (
          <HStack spacing={8}>
            <ProgressView />
            <Text font={14} foregroundStyle="secondaryLabel">
              正在读取账号状态…
            </Text>
          </HStack>
        ) : status.loggedIn ? (
          <VStack alignment="leading" spacing={14}>
            <Text font={16} bold>
              {`当前已登录：${status.name || "已验证账号"}`}
            </Text>
            <Text font={13} foregroundStyle="secondaryLabel">
              登录凭证已保存在本地，可直接返回播放视频。
            </Text>
            <HStack spacing={12}>
              <Button
                title="返回播放"
                buttonStyle="borderedProminent"
                action={() => finish(true)}
              />
              <Button
                title="退出登录"
                role="destructive"
                buttonStyle="bordered"
                disabled={busy}
                action={() => void handleLogout()}
              />
            </HStack>
          </VStack>
        ) : verifying ? (
          <VStack alignment="leading" spacing={12}>
            <Text font={14} bold>
              {mode === "guest" ? "一键游客登录 · 安全验证" : "账号密码登录 · 安全验证"}
            </Text>
            <Text font={12} foregroundStyle="secondaryLabel">
              向右拖动滑块，让拼图块与缺口重合即可自动登录。
            </Text>
            {!captcha ? (
              <HStack spacing={8} padding={{ vertical: 24 }}>
                <ProgressView />
                <Text font={13} foregroundStyle="secondaryLabel">
                  正在加载滑块验证码…
                </Text>
              </HStack>
            ) : (
              <WebView
                controller={wvController}
                frame={{ height: 270, maxWidth: "infinity" }}
              />
            )}
            {busy ? (
              <HStack spacing={8}>
                <ProgressView />
                <Text font={13} foregroundStyle="secondaryLabel">
                  正在提交验证并登录…
                </Text>
              </HStack>
            ) : null}
          </VStack>
        ) : (
          <VStack alignment="leading" spacing={14}>
            {status.guest ? (
              <Picker
                title="登录方式"
                value={mode}
                onChanged={(v: string) => {
                  setMode(v as "guest" | "login")
                  setErrorMsg(null)
                }}
                pickerStyle="segmented"
              >
                <Text tag="guest">一键游客登录</Text>
                <Text tag="login">账号密码登录</Text>
              </Picker>
            ) : null}

            {mode === "guest" && status.guest ? (
              <VStack alignment="leading" spacing={12}>
                <Text font={14}>
                  无需手动注册，系统将自动创建游客账号并保存登录凭证；只需完成一次滑块拼图验证即可播放。
                </Text>
                <Button
                  title="开始滑块验证并一键登录"
                  buttonStyle="borderedProminent"
                  action={() => void startGuestVerify()}
                />
              </VStack>
            ) : (
              <VStack alignment="leading" spacing={12}>
                <TextField
                  title="用户名或邮箱"
                  prompt="请输入用户名或邮箱"
                  value={identifier}
                  onChanged={setIdentifier}
                  textInputAutocapitalization="never"
                  autocorrectionDisabled
                />
                <TextField
                  title="密码"
                  prompt="请输入密码"
                  value={password}
                  onChanged={setPassword}
                  textInputAutocapitalization="never"
                  autocorrectionDisabled
                />
                <Button
                  title="下一步：滑块验证"
                  buttonStyle="borderedProminent"
                  action={() => void startLoginVerify()}
                />
              </VStack>
            )}

            {status.registerUrl ? (
              <Button
                title="没有账号？在浏览器中打开网站注册"
                action={() => {
                  void Safari.openURL(status.registerUrl!)
                }}
              />
            ) : null}
          </VStack>
        )}

        {errorMsg ? (
          <Text font={13} foregroundStyle="systemRed">
            {errorMsg}
          </Text>
        ) : null}
        <Spacer />
      </VStack>
    </NavigationStack>
  )
}

export async function presentAccountLogin(sourceId: string, sourceName: string): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    let settled = false
    const settle = (ok: boolean) => {
      if (settled) return
      settled = true
      resolve(ok)
    }
    void Navigation.present({
      element: <AccountLoginView sourceId={sourceId} sourceName={sourceName} onResult={settle} />,
    }).then(
      () => settle(false),
      () => settle(false)
    )
  })
}

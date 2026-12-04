export interface Notification {
  title: string;
  message: string;
  priority: number;
  url?: string;
}

export interface Notifier {
  send(notification: Notification): Promise<void>;
}

export interface GotifyOptions {
  baseUrl?: string;
  token?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function redact(value: string, token?: string): string {
  if (!token) return value;
  return value.split(token).join("[redacted]");
}

export class GotifyNotifier implements Notifier {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: GotifyOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async send(notification: Notification): Promise<void> {
    const { baseUrl, token } = this.options;
    if (!baseUrl || !token) {
      throw new Error("gotify is not configured (GOTIFY_URL/GOTIFY_TOKEN)");
    }

    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      this.options.timeoutMs ?? 15_000,
    );
    try {
      const response = await this.fetchImpl(
        `${baseUrl.replace(/\/$/, "")}/message`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "X-Gotify-Key": token,
          },
          body: JSON.stringify({
            title: notification.title,
            message: notification.message,
            priority: notification.priority,
            ...(notification.url
              ? {
                  extras: {
                    "client::notification": {
                      click: { url: notification.url },
                    },
                  },
                }
              : {}),
          }),
          signal: controller.signal,
        },
      );

      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(
          redact(
            `gotify ${response.status}: ${text.slice(0, 200)}`,
            token,
          ),
        );
      }
    } catch (error) {
      if (error instanceof Error) {
        throw new Error(redact(error.message, token));
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}

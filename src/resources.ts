import type { Postyard } from "./client.js";
import type {
  AgentUsageList,
  AppPasswordList,
  ConnectionSettings,
  ConversationDeleted,
  ConversationDetail,
  ConversationPage,
  ConversationSummary,
  CreatedAppPassword,
  CreatedEndpoint,
  CreateEndpointRequest,
  CreateMailboxRequest,
  DeliveryList,
  DeliveryView,
  DisplayHtml,
  DomainDetail,
  DomainList,
  DraftInput,
  EndpointList,
  MailboxList,
  MailboxView,
  MeResponse,
  MessageDetail,
  MessageView,
  ReplyInput,
  RotatedSecret,
  ScheduledSendView,
  SendDetail,
  SendPage,
  SendView,
  SuppressionList,
  UpdateMailboxRequest,
  UploadedAttachment,
  UsageReport,
} from "./generated/openapi.js";
import type { CallOptions, Query, SendOptions } from "./operations.js";

export type ListConversationsParams = Query<"/v1/conversations">;
export type ListSendsParams = Query<"/v1/sends">;

class Resource {
  readonly #client: Postyard;

  constructor(client: Postyard) {
    this.#client = client;
  }

  protected get client(): Postyard {
    return this.#client;
  }
}

/** Every item of a cursor-paged list, fetching pages as they are needed. */
async function* paginate<T>(
  fetchPage: (cursor: string | undefined) => Promise<{ items: T[]; next_cursor?: string | null }>,
  start: string | undefined,
): AsyncGenerator<T, void, undefined> {
  let cursor = start;
  do {
    const page = await fetchPage(cursor);
    yield* page.items;
    cursor = page.next_cursor ?? undefined;
  } while (cursor !== undefined);
}

/** A send always has a key, so that retrying it can never send twice. */
function keyed(options: SendOptions): SendOptions {
  return { ...options, idempotencyKey: options.idempotencyKey ?? crypto.randomUUID() };
}

export class Me extends Resource {
  /** The caller: its organization, scopes, restriction and plan. */
  get(options: CallOptions = {}): Promise<MeResponse> {
    return this.client.request("get", "/v1/me", options);
  }
}

export class Usage extends Resource {
  /** Domains, mailboxes, storage and external recipients against their limits. */
  get(options: CallOptions = {}): Promise<UsageReport> {
    return this.client.request("get", "/v1/usage", options);
  }

  /** API keys and connections with what each sent in the last 24 hours. */
  agents(options: CallOptions = {}): Promise<AgentUsageList> {
    return this.client.request("get", "/v1/usage/agents", options);
  }
}

export class Domains extends Resource {
  list(options: CallOptions = {}): Promise<DomainList> {
    return this.client.request("get", "/v1/domains", options);
  }

  /** Adds a domain. The result has the DNS records to publish. */
  create(name: string, options: CallOptions = {}): Promise<DomainDetail> {
    return this.client.request("post", "/v1/domains", { ...options, body: { name } });
  }

  get(id: string, options: CallOptions = {}): Promise<DomainDetail> {
    return this.client.request("get", "/v1/domains/{id}", { ...options, params: { id } });
  }

  delete(id: string, options: CallOptions = {}): Promise<void> {
    return this.client.request("delete", "/v1/domains/{id}", { ...options, params: { id } });
  }

  /** Checks the domain's DNS now. */
  check(id: string, options: CallOptions = {}): Promise<DomainDetail> {
    return this.client.request("post", "/v1/domains/{id}/check", { ...options, params: { id } });
  }
}

export class Mailboxes extends Resource {
  list(options: CallOptions = {}): Promise<MailboxList> {
    return this.client.request("get", "/v1/mailboxes", options);
  }

  create(input: CreateMailboxRequest, options: CallOptions = {}): Promise<MailboxView> {
    return this.client.request("post", "/v1/mailboxes", { ...options, body: input });
  }

  get(id: string, options: CallOptions = {}): Promise<MailboxView> {
    return this.client.request("get", "/v1/mailboxes/{id}", { ...options, params: { id } });
  }

  update(id: string, input: UpdateMailboxRequest, options: CallOptions = {}): Promise<MailboxView> {
    return this.client.request("patch", "/v1/mailboxes/{id}", { ...options, params: { id }, body: input });
  }

  delete(id: string, options: CallOptions = {}): Promise<void> {
    return this.client.request("delete", "/v1/mailboxes/{id}", { ...options, params: { id } });
  }

  addAlias(id: string, address: string, options: CallOptions = {}): Promise<MailboxView> {
    return this.client.request("post", "/v1/mailboxes/{id}/aliases", { ...options, params: { id }, body: { address } });
  }

  removeAlias(id: string, address: string, options: CallOptions = {}): Promise<MailboxView> {
    return this.client.request("delete", "/v1/mailboxes/{id}/aliases/{address}", {
      ...options,
      params: { id, address },
    });
  }

  /** IMAP and SMTP hosts, ports and username. */
  connectionSettings(id: string, options: CallOptions = {}): Promise<ConnectionSettings> {
    return this.client.request("get", "/v1/mailboxes/{id}/connection-settings", { ...options, params: { id } });
  }

  listAppPasswords(id: string, options: CallOptions = {}): Promise<AppPasswordList> {
    return this.client.request("get", "/v1/mailboxes/{id}/app-passwords", { ...options, params: { id } });
  }

  /** A password for an IMAP or SMTP app. The secret is returned only here. */
  createAppPassword(id: string, name: string, options: CallOptions = {}): Promise<CreatedAppPassword> {
    return this.client.request("post", "/v1/mailboxes/{id}/app-passwords", { ...options, params: { id }, body: { name } });
  }

  revokeAppPassword(id: string, appPasswordId: string, options: CallOptions = {}): Promise<void> {
    return this.client.request("delete", "/v1/mailboxes/{id}/app-passwords/{app_password_id}", {
      ...options,
      params: { id, app_password_id: appPasswordId },
    });
  }
}

export class Conversations extends Resource {
  /** One page, newest first. Reading never marks anything read. */
  list(params: ListConversationsParams = {}, options: CallOptions = {}): Promise<ConversationPage> {
    return this.client.request("get", "/v1/conversations", { ...options, query: params });
  }

  /** Every conversation, page after page. */
  iterate(params: ListConversationsParams = {}, options: CallOptions = {}): AsyncGenerator<ConversationSummary, void, undefined> {
    return paginate((cursor) => this.list({ ...params, cursor }, options), params.cursor);
  }

  /** The conversation and its messages, oldest first, without their bodies. */
  get(id: string, options: CallOptions = {}): Promise<ConversationDetail> {
    return this.client.request("get", "/v1/conversations/{id}", { ...options, params: { id } });
  }

  /**
   * Moves the conversation to Trash and deletes its drafts for good. Name those drafts in
   * `drafts`; a draft that is not named refuses the call with `conversation_changed`.
   */
  delete(id: string, drafts: string[] = [], options: CallOptions = {}): Promise<ConversationDeleted> {
    const query = drafts.length > 0 ? { drafts: drafts.join(",") } : {};
    return this.client.request("delete", "/v1/conversations/{id}", { ...options, params: { id }, query });
  }

  /** Puts the messages that `delete` moved back where they were. */
  restore(id: string, options: CallOptions = {}): Promise<ConversationSummary> {
    return this.client.request("post", "/v1/conversations/{id}/restore", { ...options, params: { id } });
  }
}

export class Messages extends Resource {
  /**
   * A message with its body. `html` is the sender's raw HTML: never render it. With `display` it
   * is prepared for a sandboxed iframe, and `remote` then allows remote images.
   */
  get(
    id: string,
    { display, remote, ...options }: CallOptions & { display?: boolean; remote?: boolean } = {},
  ): Promise<MessageDetail> {
    const query = { display: display ? 1 : undefined, remote: remote ? 1 : undefined };
    return this.client.request("get", "/v1/messages/{id}", { ...options, params: { id }, query });
  }

  /** Only the HTML prepared for a sandboxed iframe. */
  displayHtml(id: string, { remote, ...options }: CallOptions & { remote?: boolean } = {}): Promise<DisplayHtml> {
    const query = { remote: remote ? 1 : undefined };
    return this.client.request("get", "/v1/messages/{id}/display-html", { ...options, params: { id }, query });
  }

  getAttachment(id: string, attachmentId: string, options: CallOptions = {}): Promise<Blob> {
    return this.client.download("/v1/messages/{id}/attachments/{attachment_id}", {
      ...options,
      params: { id, attachment_id: attachmentId },
    });
  }

  setRead(id: string, read: boolean, options: CallOptions = {}): Promise<void> {
    return this.client.request("post", "/v1/messages/{id}/read", { ...options, params: { id }, body: { read } });
  }

  /** Marks the message as processed by an agent. Does not change whether it is read. */
  setHandled(id: string, handled: boolean, options: CallOptions = {}): Promise<void> {
    return this.client.request("post", "/v1/messages/{id}/handled", { ...options, params: { id }, body: { handled } });
  }

  /** Sends a new message from the mailbox. */
  send(mailboxId: string, input: DraftInput, options: SendOptions = {}): Promise<SendView> {
    return this.client.request("post", "/v1/mailboxes/{id}/messages", {
      ...keyed(options),
      params: { id: mailboxId },
      body: input,
    });
  }

  /** Replies to the message and sends the reply. */
  reply(id: string, input: ReplyInput, options: SendOptions = {}): Promise<SendView> {
    return this.client.request("post", "/v1/messages/{id}/reply", { ...keyed(options), params: { id }, body: input });
  }
}

export class Drafts extends Resource {
  /** Nothing is sent: the draft appears in the mailbox's Drafts folder. */
  create(mailboxId: string, input: DraftInput, options: CallOptions = {}): Promise<MessageView> {
    return this.client.request("post", "/v1/mailboxes/{id}/drafts", { ...options, params: { id: mailboxId }, body: input });
  }

  /** A reply draft in the message's thread. Its recipients come from the message. */
  createReply(messageId: string, input: ReplyInput, options: CallOptions = {}): Promise<MessageView> {
    return this.client.request("post", "/v1/messages/{id}/reply-drafts", {
      ...options,
      params: { id: messageId },
      body: input,
    });
  }

  /** Replaces the draft's content. Its id stays the same. */
  update(id: string, input: DraftInput, options: CallOptions = {}): Promise<MessageView> {
    return this.client.request("patch", "/v1/drafts/{id}", { ...options, params: { id }, body: input });
  }

  delete(id: string, options: CallOptions = {}): Promise<void> {
    return this.client.request("delete", "/v1/drafts/{id}", { ...options, params: { id } });
  }

  send(id: string, options: SendOptions = {}): Promise<SendView> {
    return this.client.request("post", "/v1/drafts/{id}/send", { ...keyed(options), params: { id } });
  }

  /** Sends the draft later, 1 minute to 90 days from now. */
  schedule(id: string, sendAt: Date | string, options: CallOptions = {}): Promise<ScheduledSendView> {
    const send_at = typeof sendAt === "string" ? sendAt : sendAt.toISOString();
    return this.client.request("post", "/v1/drafts/{id}/schedule", { ...options, params: { id }, body: { send_at } });
  }

  cancelSchedule(id: string, options: CallOptions = {}): Promise<void> {
    return this.client.request("delete", "/v1/drafts/{id}/schedule", { ...options, params: { id } });
  }

  /** Uploads a file, at most 17 MB. Put the result in `attachments` of a draft or a send. */
  uploadAttachment(mailboxId: string, file: Blob, name: string, options: CallOptions = {}): Promise<UploadedAttachment> {
    const form = new FormData();
    form.append("file", file, name);
    return this.client.upload("/v1/mailboxes/{id}/attachments", { id: mailboxId }, form, options);
  }
}

export class Sends extends Resource {
  /** One page of sent messages with their recipients' status, newest first. Kept 180 days. */
  list(params: ListSendsParams = {}, options: CallOptions = {}): Promise<SendPage> {
    return this.client.request("get", "/v1/sends", { ...options, query: params });
  }

  /** Every send, page after page. */
  iterate(params: ListSendsParams = {}, options: CallOptions = {}): AsyncGenerator<SendView, void, undefined> {
    return paginate((cursor) => this.list({ ...params, cursor }, options), params.cursor);
  }

  /** One send with each recipient's delivery history. */
  get(id: string, options: CallOptions = {}): Promise<SendDetail> {
    return this.client.request("get", "/v1/sends/{id}", { ...options, params: { id } });
  }

  /** Addresses that bounced or complained, to which Postyard refuses to send. */
  listSuppressions(options: CallOptions = {}): Promise<SuppressionList> {
    return this.client.request("get", "/v1/suppressions", options);
  }

  removeSuppression(address: string, options: CallOptions = {}): Promise<void> {
    return this.client.request("delete", "/v1/suppressions/{address}", { ...options, params: { address } });
  }
}

export class Webhooks extends Resource {
  list(options: CallOptions = {}): Promise<EndpointList> {
    return this.client.request("get", "/v1/webhooks", options);
  }

  /** The signing secret is returned only here. */
  create(input: CreateEndpointRequest, options: CallOptions = {}): Promise<CreatedEndpoint> {
    return this.client.request("post", "/v1/webhooks", { ...options, body: input });
  }

  delete(id: string, options: CallOptions = {}): Promise<void> {
    return this.client.request("delete", "/v1/webhooks/{id}", { ...options, params: { id } });
  }

  /** A new signing secret. The old one keeps signing too for 24 hours. */
  rotateSecret(id: string, options: CallOptions = {}): Promise<RotatedSecret> {
    return this.client.request("post", "/v1/webhooks/{id}/rotate-secret", { ...options, params: { id } });
  }

  /** Sends a `webhook.test` event to this endpoint only. */
  sendTest(id: string, options: CallOptions = {}): Promise<DeliveryView> {
    return this.client.request("post", "/v1/webhooks/{id}/test", { ...options, params: { id } });
  }

  /** The endpoint's recent deliveries: `limit` is 1 to 200, default 50. */
  listDeliveries(id: string, { limit, ...options }: CallOptions & { limit?: number } = {}): Promise<DeliveryList> {
    return this.client.request("get", "/v1/webhooks/{id}/deliveries", { ...options, params: { id }, query: { limit } });
  }

  /** Delivers the same event again. */
  replayDelivery(deliveryId: string, options: CallOptions = {}): Promise<DeliveryView> {
    return this.client.request("post", "/v1/webhook-deliveries/{id}/replay", { ...options, params: { id: deliveryId } });
  }
}

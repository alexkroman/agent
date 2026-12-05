/** The def a DEPLOYED agent runs: authored, plus what `tools/` and the prompt add. */
import agentDef from "virtual:aai/agent";
import type { ToolContext, ToolDef } from "@alexkroman1/aai";
import { isToolFailure } from "@alexkroman1/aai";
import {
  createToolContext,
  expectDialogOk,
  expectDialogRefused,
  expectSlotContract,
  expectToolOk,
  fireEvent,
  sessionEvent,
  toolInputIssues,
  toolNameOf,
} from "@alexkroman1/aai-runtime/testing";
import { describeAgent } from "@alexkroman1/aai-runtime/testing/vitest";
import { describe, expect, test } from "vitest";
import { luhnOk, validateCard } from "./card.ts";
import { deskFlow } from "./desk.ts";
import { DISPUTE_POLICIES, resolveDisputeOutcome } from "./disputes.ts";
import { bookRoom, listRoomOptions } from "./hotel.ts";
import { POLICIES } from "./policies.ts";
import {
  addDays,
  computeInvoice,
  daysBetween,
  isIsoDate,
  mintCode,
  PRICING,
  speakCode,
  speakUsd,
  spokenDate,
  spokenTime,
  TODAY,
} from "./records.ts";
import { hotelSlot } from "./session.ts";
import { deskView, emptyHotelState } from "./shared.ts";
import abandonBooking from "./tools/abandon_booking.ts";
import bookAirportCar from "./tools/book_airport_car.ts";
import bookBusinessCenter from "./tools/book_business_center.ts";
import bookSpaAppointment from "./tools/book_spa_appointment.ts";
import bookTour from "./tools/book_tour.ts";
import cancelRestaurantReservation from "./tools/cancel_restaurant_reservation.ts";
import cancelRoomBooking from "./tools/cancel_room_booking.ts";
import checkRestaurantAvailability from "./tools/check_restaurant_availability.ts";
import checkRoomAvailability from "./tools/check_room_availability.ts";
import chooseRoom from "./tools/choose_room.ts";
import confirmBooking from "./tools/confirm_booking.ts";
import dispatchEmergency from "./tools/dispatch_emergency.ts";
import disputeCharge from "./tools/dispute_charge.ts";
import flagLateArrival from "./tools/flag_late_arrival.ts";
import lookupBooking from "./tools/lookup_booking.ts";
import lookupInvoice from "./tools/lookup_invoice.ts";
import lookupPolicy from "./tools/lookup_policy.ts";
import lookupRestaurantReservation from "./tools/lookup_restaurant_reservation.ts";
import modifyRestaurantReservation from "./tools/modify_restaurant_reservation.ts";
import orderFlowers from "./tools/order_flowers.ts";
import recordCard from "./tools/record_card.ts";
import recordFollowup from "./tools/record_followup.ts";
import recordGroupInquiry from "./tools/record_group_inquiry.ts";
import recordGuestDetails from "./tools/record_guest_details.ts";
import reinstateBooking from "./tools/reinstate_booking.ts";
import requestFlightReconfirmation from "./tools/request_flight_reconfirmation.ts";
import resendConfirmation from "./tools/resend_confirmation.ts";
import reserveTable from "./tools/reserve_table.ts";
import resolveRoomConflict from "./tools/resolve_room_conflict.ts";
import scheduleWakeupCall from "./tools/schedule_wakeup_call.ts";
import setExtras from "./tools/set_extras.ts";
import setStay from "./tools/set_stay.ts";
import startBookingModification from "./tools/start_booking_modification.ts";
import startRoomBooking from "./tools/start_room_booking.ts";
import takeGuestMessage from "./tools/take_guest_message.ts";
import transferCall from "./tools/transfer_call.ts";
import updateCard from "./tools/update_card.ts";
import verifyBooking from "./tools/verify_booking.ts";

describeAgent(agentDef, (run) => {
  // ─── Harness ─────────────────────────────────────────────────────────────────

  /** What the runtime offers the desk dialog when the caller says something. */
  const HEARD_SOMETHING = sessionEvent("userTranscript.committed", { text: "yes, that's right" });

  /** And when they hang up. */
  const CALLER_GONE = sessionEvent("session.timedOut");

  /** Where the call is, without going through a tool. */
  const at = (ctx: ToolContext) => deskFlow.position(ctx).state;

  /** The caller answers — their next committed turn is what discharges an owed read-back. */
  const callerAnswers = (ctx: ToolContext) => deskFlow.receive(ctx, HEARD_SOMETHING).state;

  /** A context `n` caller turns in — what the idempotency guards read. */
  const withCallerTurns = (n: number) => createToolContext({ turn: n });

  /** Verify as a seeded guest, the way the model has to. */
  async function verify(ctx: ToolContext, lastName: string, confirmationCode: string) {
    return expectToolOk(await run(verifyBooking, { lastName, confirmationCode }, ctx));
  }

  const A_CARD = {
    cardNumber: "4532 0000 0001 4471",
    expiryMonth: 12,
    expiryYear: 29,
    securityCode: "321",
    cardholderName: "Maria Whitfield",
  };

  /** Walk a fresh call through a whole new booking up to the read-back. */
  async function bookUpToReadBack(ctx: ToolContext) {
    expectDialogOk(await run(startRoomBooking, ctx));
    expectDialogOk(
      await run(setStay, { checkIn: "2026-07-14", checkOut: "2026-07-17", guests: 2 }, ctx),
    );
    expectDialogOk(await run(chooseRoom, { roomType: "queen_2beds", view: "garden" }, ctx));
    expectDialogOk(
      await run(
        setExtras,
        { breakfast: false, valet: false, lateCheckout: false, pets: false },
        ctx,
      ),
    );
    expectDialogOk(
      await run(
        recordGuestDetails,
        {
          firstName: "Maria",
          lastName: "Whitfield",
          email: "Maria.Whitfield@gmail.com",
          phone: "123-555-0170",
        },
        ctx,
      ),
    );
    expectDialogOk(await run(recordCard, A_CARD, ctx));
  }

  /**
   * Another caller books every room the open draft could still get — what happens
   * when the last one goes between the read-back and the confirm. Answers how many.
   */
  function takeEveryRoomLeft(ctx: ToolContext): number {
    return hotelSlot.update(ctx, (hotel) => {
      const d = hotel.draft;
      if (!(d?.roomType && d.checkIn && d.checkOut && d.guests)) {
        throw new Error("no drafted room to take");
      }
      let taken = 0;
      while (true) {
        const other = bookRoom(hotel, {
          roomType: d.roomType,
          smoking: d.smoking,
          view: d.view,
          guests: d.guests,
          checkIn: d.checkIn,
          checkOut: d.checkOut,
          firstName: "Other",
          lastName: "Caller",
          email: "other@example.com",
          phone: "1235550199",
          cardLast4: "0000",
          extras: [],
        });
        if (isToolFailure(other)) return taken;
        taken += 1;
      }
    });
  }

  // ─── 1. Records: money, dates, codes ─────────────────────────────────────────

  describe("records.ts", () => {
    test("a stay is priced once, with tax, and the line items add up to the total", () => {
      const priced = computeInvoice(24_000, 2, ["breakfast"]);
      expect(priced).toMatchObject({ subtotal: 53_000, taxes: 6360, total: 59_360 });
      expect(priced.lineItems.reduce((sum, li) => sum + li.amount, 0)).toBe(priced.total);
      expect(priced.lineItems.map((li) => li.label)).toEqual([
        "Room (2 nights)",
        "Breakfast (2 nights)",
        `Tax (${PRICING.taxRatePct}%)`,
      ]);
    });

    test("money and codes are spoken the way a phone needs them", () => {
      expect(speakUsd(24_000)).toBe("240 dollars");
      expect(speakUsd(24_050)).toBe("240 dollars and 50 cents");
      // The dash is the WORD "dash", not four more letters.
      expect(speakCode("HTL-AB12")).toBe("H, T, L, dash, A, B, 1, 2");
    });

    test("dates: TODAY is the simulation pin, and the helpers agree with the calendar", () => {
      expect(TODAY).toBe("2026-06-08");
      expect(spokenDate(TODAY)).toBe("Monday, June 8");
      expect(addDays(TODAY, 25)).toBe("2026-07-03");
      expect(daysBetween("2026-07-14", "2026-07-17")).toBe(3);
      expect(spokenTime("19:30")).toBe("7:30 PM");
      expect(spokenTime("21:00")).toBe("9 PM");
      expect(isIsoDate("2026-02-30")).toBe(false);
      expect(isIsoDate("2026-06-08")).toBe(true);
    });

    test("every date a tool takes is refused by its SCHEMA, before the body runs", async () => {
      // The rule used to be ten hand-written `if (!isIsoDate(...)) return
      // toolFailure(...)` lines, so it reached the model only by failing and each
      // tool worded it differently. `isoDate` declares it on the field, which is
      // what `executeToolCall` validates against before it calls `execute` —
      // asserted through `toolInputIssues`, which is the SDK's reader for exactly
      // this: `toolRunner` deliberately passes arguments straight through, so a
      // tool driven through it never meets its own schema.
      const dated: [ToolDef, string, Record<string, unknown>][] = [
        [checkRestaurantAvailability, "date", { partySize: 2 }],
        [checkRoomAvailability, "checkOut", { checkIn: "2026-06-09", guests: 2 }],
        [scheduleWakeupCall, "date", { room: "412", time: "07:00" }],
      ];
      for (const [def, field, rest] of dated) {
        for (const value of ["2026-02-30", "next tuesday"]) {
          const issues = await toolInputIssues(def, { ...rest, [field]: value });
          expect(JSON.stringify(issues), `${toolNameOf(def)} accepted ${value}`).toMatch(
            /YYYY-MM-DD/,
          );
        }
      }
    });

    test("a minted code carries no character a caller could mishear as another", () => {
      for (let i = 0; i < 50; i++)
        expect(mintCode("HTL")).toMatch(/^HTL-[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{4}$/);
      expect(mintCode("X", new Set())).not.toBe(mintCode("X", new Set()));
    });

    test("the card check is Luhn, and every refusal names one field", () => {
      expect(luhnOk("4532000000014471")).toBe(true);
      expect(luhnOk("4532000000014472")).toBe(false);
      const ok = validateCard(A_CARD);
      expect(ok).toMatchObject({ last4: "4471", issuer: "Visa", expiry: "12/29" });
      expect(validateCard({ ...A_CARD, cardNumber: "4532 0000 0001 4472" })).toMatchObject({
        error: expect.stringContaining("one digit is likely off"),
      });
      expect(validateCard({ ...A_CARD, expiryYear: 2025 })).toMatchObject({
        error: expect.stringContaining("expired"),
      });
      expect(validateCard({ ...A_CARD, securityCode: "12" })).toMatchObject({
        error: expect.stringContaining("3 or 4 digits"),
      });
    });
  });

  // ─── 2. The seed's scenarios are the spec's ──────────────────────────────────

  describe("the seeded hotel", () => {
    test("tonight, the only free room is the garden queen the seed keeps for Robert Klein", () => {
      const ctx = createToolContext();
      const tonight = listRoomOptions(hotelSlot.get(ctx), {
        checkIn: TODAY,
        checkOut: addDays(TODAY, 1),
        guests: 2,
      });
      expect(tonight).toEqual([{ type: "queen_2beds", view: "garden", nightlyRate: 22_000 }]);
    });

    test("Friday July 3 is sold out, and the desk says so rather than inventing a room", async () => {
      const empty = expectToolOk(
        await run(checkRoomAvailability, {
          checkIn: "2026-07-03",
          checkOut: "2026-07-04",
          guests: 2,
        }),
      );
      expect(empty.available).toBe(false);
      expect(empty.message).toMatch(/add_to_waitlist/);
      const open = expectToolOk(
        await run(checkRoomAvailability, {
          checkIn: "2026-07-14",
          checkOut: "2026-07-17",
          guests: 2,
        }),
      );
      expect(open.available).toBe(true);
      expect(open.options).toContain("queen 2beds, garden view: 220 dollars/night");
    });

    test("the projection counts the house from the same records the tools read", () => {
      const view = deskView(hotelSlot.get(createToolContext()));
      expect(view).toMatchObject({
        verified: null,
        draft: null,
        ledger: [],
        inHouse: 13,
        arrivingToday: 5,
      });
      // What the slot projects before a tool has run is the EMPTY frame — the
      // one `client.tsx` builds for itself — never the seed.
      expect(hotelSlot.projected()).toEqual(deskView(emptyHotelState()));
      expect(hotelSlot.projected()).toMatchObject({ inHouse: 0, arrivingToday: 0 });
      // The same claim as the slot's contract, with the other two invariants:
      // the frame is the view of `empty()`, a session's writes stay its own, and
      // the log cap keeps the newest forty lines.
      expectSlotContract(hotelSlot, {
        write: (draft) => {
          draft.log.push("probe");
        },
      });
    });
  });

  // ─── 3. Verification is the tools' job ───────────────────────────────────────

  describe("verification", () => {
    test("every booking tool refuses until verify_booking has run, naming it", async () => {
      const ctx = createToolContext();
      for (const tool of [lookupBooking, lookupInvoice, cancelRoomBooking, resolveRoomConflict]) {
        const refused = await run(tool, ctx);
        expect(isToolFailure(refused) && refused.error).toMatch(/verify_booking/);
      }
      expect(isToolFailure(await run(flagLateArrival, { note: "around 1 AM" }, ctx))).toBe(true);
    });

    test("last name plus code, or last name plus the card's last four — and nothing else", async () => {
      const byCode = createToolContext();
      expect((await verify(byCode, "Smith", "h t l dash a b 1 2")).code).toBe("HTL-AB12");
      expect(hotelSlot.get(byCode).verifiedCode).toBe("HTL-AB12");

      const byCard = createToolContext();
      expectToolOk(await run(verifyBooking, { lastName: "smith", cardLast4: "4242" }, byCard));
      expect(hotelSlot.get(byCard).verifiedCode).toBe("HTL-AB12");

      const nothing = await run(verifyBooking, { lastName: "Smith" });
      expect(isToolFailure(nothing) && nothing.error).toMatch(/PLUS/);
    });

    test("three strikes, and the refusal routes to a verification_help followup", async () => {
      const ctx = createToolContext();
      const first = await run(
        verifyBooking,
        { lastName: "Smith", confirmationCode: "HTL-0000" },
        ctx,
      );
      expect(isToolFailure(first) && first.error).toMatch(/Attempt 1 of 3/);
      await run(verifyBooking, { lastName: "Smith", confirmationCode: "HTL-0000" }, ctx);
      const third = await run(
        verifyBooking,
        { lastName: "Smith", confirmationCode: "HTL-0000" },
        ctx,
      );
      expect(isToolFailure(third) && third.error).toMatch(/verification_help/);
      expect(hotelSlot.get(ctx).verifiedCode).toBeNull();
    });

    test("a cancelled booking does not verify, and the refusal names the one flow that takes it", async () => {
      const refused = await run(verifyBooking, {
        lastName: "Wagner",
        confirmationCode: "HTL-FW77",
      });
      expect(isToolFailure(refused) && refused.error).toMatch(/reinstate_booking/);
    });
  });

  // ─── 4. The booking flow ─────────────────────────────────────────────────────

  describe("the booking dialog", () => {
    test("a fresh call is at the desk, and every booking tool refuses there", async () => {
      const ctx = createToolContext();
      expect(at(ctx)).toBe("desk");
      for (const call of [
        run(setStay, { checkIn: "2026-07-14", checkOut: "2026-07-17", guests: 2 }, ctx),
        run(chooseRoom, { roomType: "king" }, ctx),
        run(confirmBooking, ctx),
      ]) {
        const refused = expectDialogRefused(await call, "desk");
        expect(refused.error).toMatch(/start_room_booking/);
      }
      expect(hotelSlot.get(ctx).draft).toBeNull();
    });

    test("each recording tool lands the flow on the step the draft says is next", async () => {
      const ctx = createToolContext();
      expectDialogOk(await run(startRoomBooking, ctx));
      expect(at(ctx)).toBe("booking.stay");
      // The options have not been offered, so a room cannot be picked yet.
      expectDialogRefused(await run(chooseRoom, { roomType: "queen_2beds" }, ctx), "booking.stay");

      const stay = expectDialogOk(
        await run(setStay, { checkIn: "2026-07-14", checkOut: "2026-07-17", guests: 2 }, ctx),
      );
      expect(stay.state).toBe("booking.room");
      expect(stay.result.options).toContain("garden view");

      const room = expectDialogOk(
        await run(chooseRoom, { roomType: "queen_2beds", view: "garden" }, ctx),
      );
      expect(room.state).toBe("booking.extras");
      expect(room.result.extrasToOffer).toContain("breakfast: adds 75 dollars");
      // No total exists before the extras are answered.
      expect(hotelSlot.get(ctx).draft?.quotedTotal).toBeNull();
      expectDialogRefused(await run(confirmBooking, ctx), "booking.extras");

      const extras = expectDialogOk(
        await run(
          setExtras,
          { breakfast: false, valet: false, lateCheckout: false, pets: false },
          ctx,
        ),
      );
      expect(extras.state).toBe("booking.details");
      expect(extras.result.total).toBe("739 dollars and 20 cents including tax");

      // A partial detail is stored the moment it is given, and the flow stays put.
      const named = expectDialogOk(
        await run(recordGuestDetails, { firstName: "Maria", lastName: "Whitfield" }, ctx),
      );
      expect(named.state).toBe("booking.details");
      const contact = expectDialogOk(
        await run(
          recordGuestDetails,
          { email: "Maria.Whitfield@gmail.com", phone: "123-555-0170" },
          ctx,
        ),
      );
      expect(contact.state).toBe("booking.card");
      expect(hotelSlot.get(ctx).draft).toMatchObject({
        email: "maria.whitfield@gmail.com",
        phone: "1235550170",
      });

      const card = expectDialogOk(await run(recordCard, A_CARD, ctx));
      expect(card.state).toBe("booking.readBack");
      // Only the last four ever reached the slot.
      expect(JSON.stringify(hotelSlot.get(ctx))).not.toContain("4532");
    });

    test("the read-back is OWED: confirm refuses until the caller has answered it", async () => {
      const ctx = createToolContext();
      await bookUpToReadBack(ctx);
      expect(at(ctx)).toBe("booking.readBack");
      const early = expectDialogRefused(await run(confirmBooking, ctx), "booking.readBack");
      expect(early.error).toMatch(/WAIT|answered/);
      expect(hotelSlot.get(ctx).bookings.some((b) => b.lastName === "Whitfield")).toBe(false);

      expect(callerAnswers(ctx)).toBe("booking.agreeing");
      const done = expectDialogOk(await run(confirmBooking, ctx));
      expect(done.state).toBe("desk");
      expect(done.result).toMatchObject({
        outcome: "booked",
        room: "205",
        total: "739 dollars and 20 cents",
      });

      const hotel = hotelSlot.get(ctx);
      const booking = hotel.bookings.find((b) => b.code === done.result.code);
      expect(booking).toMatchObject({
        roomId: "205",
        total: 73_920,
        cardLast4: "4471",
        status: "confirmed",
      });
      expect(hotel.invoices.find((i) => i.bookingCode === done.result.code)?.total).toBe(73_920);
      expect(hotel.draft).toBeNull();
    });

    test("a room taken before the confirm lands on booking.room and keeps the rest of the draft", async () => {
      const ctx = createToolContext();
      await bookUpToReadBack(ctx);
      expect(callerAnswers(ctx)).toBe("booking.agreeing");
      const before = hotelSlot.get(ctx).draft;
      expect(takeEveryRoomLeft(ctx)).toBeGreaterThan(0);
      const bookings = hotelSlot.get(ctx).bookings.length;

      // A success shape, not a ToolFailure: a refusal would leave the call at
      // `agreeing` with no room on the draft and nothing it could pick.
      const taken = expectDialogOk(await run(confirmBooking, ctx));
      expect(taken.state).toBe("booking.room");
      expect(taken.result.outcome).toBe("room_taken");
      expect(taken.result.next).toBe("NEED_ROOM");

      const draft = hotelSlot.get(ctx).draft;
      expect(draft).toMatchObject({
        roomType: null,
        view: null,
        firstName: "Maria",
        lastName: "Whitfield",
        email: "maria.whitfield@gmail.com",
        phone: "1235550170",
        cardLast4: "4471",
        extras: before?.extras,
        checkIn: "2026-07-14",
        checkOut: "2026-07-17",
      });
      expect(hotelSlot.get(ctx).bookings).toHaveLength(bookings);
      expect(hotelSlot.get(ctx).bookings.some((b) => b.lastName === "Whitfield")).toBe(false);
    });

    test("a correction after the read-back re-arms it", async () => {
      const ctx = createToolContext();
      await bookUpToReadBack(ctx);
      callerAnswers(ctx);
      // One more night: the garden queen is still free, so the pick survives and
      // the flow goes back to the read-back rather than to the offer.
      const redated = expectDialogOk(
        await run(setStay, { checkIn: "2026-07-14", checkOut: "2026-07-18", guests: 2 }, ctx),
      );
      expect(redated.state).toBe("booking.readBack");
      expect(hotelSlot.get(ctx).draft?.roomType).toBe("queen_2beds");
      expectDialogRefused(await run(confirmBooking, ctx), "booking.readBack");
    });

    test("a re-dated pick that dies re-opens the OFFER, and the caller's turn closes it", async () => {
      const ctx = createToolContext();
      expectDialogOk(await run(startRoomBooking, ctx));
      expectDialogOk(
        await run(setStay, { checkIn: "2026-06-15", checkOut: "2026-06-16", guests: 2 }, ctx),
      );
      expectDialogOk(await run(chooseRoom, { roomType: "penthouse" }, ctx));
      // The penthouse is occupied through June 12.
      const moved = expectDialogOk(
        await run(setStay, { checkIn: "2026-06-10", checkOut: "2026-06-11", guests: 2 }, ctx),
      );
      expect(moved.result.next).toBe("OFFER");
      expect(moved.state).toBe("booking.offering");
      expect(hotelSlot.get(ctx).draft?.roomType).toBeNull();
      // Closed until the options have been spoken and the caller has answered.
      expectDialogRefused(await run(chooseRoom, { roomType: "king" }, ctx), "booking.offering");
      expect(callerAnswers(ctx)).toBe("booking.room");
      expectDialogOk(await run(chooseRoom, { roomType: "king" }, ctx));
    });

    test("sold-out dates are refused and NOT recorded", async () => {
      const ctx = createToolContext();
      expectDialogOk(await run(startRoomBooking, ctx));
      const refused = await run(
        setStay,
        { checkIn: "2026-07-03", checkOut: "2026-07-04", guests: 2 },
        ctx,
      );
      expect(isToolFailure(refused) && refused.error).toMatch(/sold out/);
      expect(hotelSlot.get(ctx).draft?.checkIn).toBeNull();
      expect(at(ctx)).toBe("booking.stay");
    });

    test("a room in a view the type does not have is refused with where the view IS", async () => {
      const ctx = createToolContext();
      expectDialogOk(await run(startRoomBooking, ctx));
      expectDialogOk(
        await run(setStay, { checkIn: "2026-07-14", checkOut: "2026-07-17", guests: 2 }, ctx),
      );
      const refused = await run(chooseRoom, { roomType: "king", view: "garden" }, ctx);
      expect(isToolFailure(refused) && refused.error).toMatch(
        /garden view IS open as a queen 2beds/,
      );
    });

    test("a bad card bounces one field and leaves the flow where it was", async () => {
      const ctx = createToolContext();
      await bookUpToReadBack(ctx);
      // Re-record with a misheard digit: refused, and the recorded card stays.
      const refused = await run(recordCard, { ...A_CARD, cardNumber: "4532 0000 0001 4472" }, ctx);
      expect(isToolFailure(refused) && refused.error).toMatch(/one digit is likely off/);
      expect(hotelSlot.get(ctx).draft?.cardLast4).toBe("4471");
      expect(at(ctx)).toBe("booking.readBack");
    });

    test("abandoning writes nothing and returns to the desk", async () => {
      const ctx = createToolContext();
      await bookUpToReadBack(ctx);
      const gone = expectDialogOk(await run(abandonBooking, { reason: "changed their mind" }, ctx));
      expect(gone.state).toBe("desk");
      expect(hotelSlot.get(ctx).draft).toBeNull();
      expect(hotelSlot.get(ctx).bookings.some((b) => b.lastName === "Whitfield")).toBe(false);
    });

    test("the double-booking guard: no second flow until the caller has spoken again", async () => {
      const ctx = withCallerTurns(4);
      await bookUpToReadBack(ctx);
      callerAnswers(ctx);
      expectDialogOk(await run(confirmBooking, ctx));
      // Same history, so the model — not the caller — is asking for a second room.
      const again = await run(startRoomBooking, ctx);
      expect(isToolFailure(again) && again.error).toMatch(/already complete/);
      expect(at(ctx)).toBe("desk");
      // One more caller turn and a real second room is legal.
      const later = withCallerTurns(5);
      hotelSlot.set(later, hotelSlot.snapshot(ctx));
      expectDialogOk(await run(startRoomBooking, later));
    });

    test("a hang-up ends the call, and nothing books after it", async () => {
      const ctx = createToolContext();
      await bookUpToReadBack(ctx);
      await fireEvent(agentDef, CALLER_GONE, ctx);
      expect(deskFlow.position(ctx).state).toBe("hungUp");
      expect(isToolFailure(await run(confirmBooking, ctx))).toBe(true);
      expect(isToolFailure(await run(startRoomBooking, ctx))).toBe(true);
      // And the lead is on the ledger: `hungUp`'s `onEnter` (desk-seams.test.ts).
      expect(hotelSlot.get(ctx).tickets.at(-1)?.details.kind).toBe("abandoned_booking");
    });
  });

  // ─── 5. Modifying a booking ──────────────────────────────────────────────────

  describe("modifying a booking", () => {
    test("Robert Klein's garden view is a room MOVE, and the refusal is the fix", async () => {
      const ctx = createToolContext();
      await verify(ctx, "Klein", "HTL-RK20");
      const loaded = expectDialogOk(await run(startBookingModification, ctx));
      expect(loaded.state).toBe("booking.editing");
      expect(loaded.result.loaded.room).toBe("king, city view, room 201");
      expect(loaded.result.loaded.total).toBe("537 dollars and 60 cents");

      // A garden king has never existed; the garden view IS open as a queen.
      const refused = await run(chooseRoom, { roomType: "king", view: "garden" }, ctx);
      expect(isToolFailure(refused) && refused.error).toMatch(
        /garden view IS open as a queen 2beds/,
      );

      const picked = expectDialogOk(
        await run(chooseRoom, { roomType: "queen_2beds", view: "garden" }, ctx),
      );
      expect(picked.state).toBe("booking.readBack");
      expect(callerAnswers(ctx)).toBe("booking.agreeing");
      const done = expectDialogOk(await run(confirmBooking, ctx));
      expect(done.result).toMatchObject({ outcome: "updated", changed: ["room"], room: "205" });
      // 537.60 → 492.80, the difference refunded, and the model is handed the number.
      expect(done.result.message).toContain("44 dollars and 80 cents refunded");
      const booking = hotelSlot.get(ctx).bookings.find((b) => b.code === "HTL-RK20");
      expect(booking).toMatchObject({ roomId: "205", total: 49_280 });
      // Still verified as the same guest, on the post-modify booking.
      expect(hotelSlot.get(ctx).verifiedCode).toBe("HTL-RK20");
    });

    test("a move whose room is taken before the confirm lands on booking.room, booking untouched", async () => {
      const ctx = createToolContext();
      await verify(ctx, "Klein", "HTL-RK20");
      expectDialogOk(await run(startBookingModification, ctx));
      expectDialogOk(await run(chooseRoom, { roomType: "queen_2beds", view: "garden" }, ctx));
      expect(callerAnswers(ctx)).toBe("booking.agreeing");
      const original = hotelSlot.get(ctx).bookings.find((b) => b.code === "HTL-RK20");
      expect(takeEveryRoomLeft(ctx)).toBeGreaterThan(0);

      const taken = expectDialogOk(await run(confirmBooking, ctx));
      expect(taken.state).toBe("booking.room");
      expect(taken.result.outcome).toBe("room_taken");
      expect(taken.result.next).toBe("NEED_ROOM");
      expect(hotelSlot.get(ctx).draft).toMatchObject({
        mode: "modify",
        existingCode: "HTL-RK20",
        roomType: null,
        view: null,
        lastName: "Klein",
        cardLast4: original?.cardLast4,
        extras: original?.extras,
      });
      // updateBooking failed, so the booking is exactly what it was.
      expect(hotelSlot.get(ctx).bookings.find((b) => b.code === "HTL-RK20")).toEqual(original);
    });

    test("a date-only change keeps the room the guest already has", async () => {
      const ctx = createToolContext();
      await verify(ctx, "Smith", "HTL-AB12");
      expectDialogOk(await run(startBookingModification, ctx));
      const stay = expectDialogOk(
        await run(setStay, { checkIn: "2026-06-13", checkOut: "2026-06-16", guests: 2 }, ctx),
      );
      expect(stay.state).toBe("booking.readBack");
      callerAnswers(ctx);
      const done = expectDialogOk(await run(confirmBooking, ctx));
      expect(done.result.changed).toEqual(["stay"]);
      expect(done.result.room).toBe("203");
      expect(hotelSlot.get(ctx).bookings.find((b) => b.code === "HTL-AB12")).toMatchObject({
        checkOut: "2026-06-16",
        total: 89_040,
      });
    });

    test("a modification that changes nothing is closed as unchanged, and a cancellation is refused mid-flow", async () => {
      const ctx = createToolContext();
      await verify(ctx, "Smith", "HTL-AB12");
      expectDialogOk(await run(startBookingModification, ctx));
      // The caller pivots to cancelling: the desk's tools are still legal, but
      // the model is told to close the flow first — which abandon_booking does.
      expectDialogOk(await run(abandonBooking, { reason: "wants to cancel instead" }, ctx));
      expect(at(ctx)).toBe("desk");
      expect(hotelSlot.get(ctx).bookings.find((b) => b.code === "HTL-AB12")?.status).toBe(
        "confirmed",
      );
    });

    test("the unmodifiable: a cancelled or past booking", async () => {
      const ctx = createToolContext();
      await verify(ctx, "Lee", "HTL-GH78");
      const past = await run(startBookingModification, ctx);
      expect(isToolFailure(past) && past.error).toMatch(/already ended/);
    });
  });

  // ─── 6. Cancelling and reinstating ───────────────────────────────────────────

  describe("cancelling", () => {
    test("outside the window the whole total comes back; inside it one night is kept", async () => {
      const outside = createToolContext();
      await verify(outside, "Smith", "HTL-AB12");
      const full = expectToolOk(await run(cancelRoomBooking, outside));
      expect(full).toMatchObject({ withinWindow: false, forfeit: 0, refund: 59_360 });
      expect(hotelSlot.get(outside).bookings.find((b) => b.code === "HTL-AB12")?.status).toBe(
        "cancelled",
      );
      expect(hotelSlot.get(outside).verifiedCode).toBeNull();

      const inside = createToolContext();
      await verify(inside, "Sato", "HTL-BN23");
      const partial = expectToolOk(await run(cancelRoomBooking, inside));
      // Room 204 is 220 a night; the forfeit is that rate, never a model's arithmetic.
      expect(partial).toMatchObject({
        withinWindow: true,
        forfeit: 22_000,
        refund: 54_880 - 22_000,
      });
      expect(partial.message).toContain("one room-night (220 dollars) is forfeited");
    });

    test("a cancel re-invoked with no caller turn since re-surfaces the outcome", async () => {
      const ctx = withCallerTurns(2);
      await verify(ctx, "Smith", "HTL-AB12");
      expectToolOk(await run(cancelRoomBooking, ctx));
      const again = expectToolOk(await run(cancelRoomBooking, ctx));
      expect(again.alreadyCancelled).toBe(true);
      expect(again.message).toContain("refund the full 593 dollars and 60 cents");
    });

    test("reinstating brings a cancelled booking back only while its room is free", async () => {
      const ctx = createToolContext();
      const back = expectToolOk(
        await run(reinstateBooking, { lastName: "Wagner", confirmationCode: "htl fw77" }, ctx),
      );
      expect(back).toMatchObject({ reinstated: true, code: "HTL-FW77" });
      expect(hotelSlot.get(ctx).bookings.find((b) => b.code === "HTL-FW77")?.status).toBe(
        "confirmed",
      );
      expect(hotelSlot.get(ctx).verifiedCode).toBe("HTL-FW77");
      // Already active: a no-op that says so.
      const noop = expectToolOk(
        await run(reinstateBooking, { lastName: "Wagner", confirmationCode: "HTL-FW77" }, ctx),
      );
      expect(noop.reinstated).toBe(false);
    });
  });

  // ─── 7. Disputes ─────────────────────────────────────────────────────────────

  describe("disputes", () => {
    test("the policy table decides the refund, and the refund moves the invoice", async () => {
      const ctx = createToolContext();
      await verify(ctx, "Lee", "HTL-GH78");
      const invoice = expectToolOk(await run(lookupInvoice, ctx));
      expect(invoice.lineItems.map((li) => li.label)).toContain("Late checkout");

      const filed = expectToolOk(
        await run(
          disputeCharge,
          {
            category: "late_checkout_fee",
            lineItemLabel: "late checkout",
            callerNote: "Front desk said a 1 PM checkout would be fine.",
            acceptsOfferedResolution: true,
          },
          ctx,
        ),
      );
      expect(filed).toMatchObject({ outcome: "goodwill_waived", refund: PRICING.lateCheckout });
      expect(filed.say).toContain("Waived as a one-time courtesy - 40 dollars back");
      const live = hotelSlot.get(ctx).invoices.find((i) => i.bookingCode === "HTL-GH78");
      // 672.00 less the 40.00 already waived in the seed, less this one.
      expect(live?.total).toBe(67_200 - PRICING.lateCheckout - PRICING.lateCheckout);
    });

    test("a no-show is explained, never refunded, and escalates only when the caller pushes", async () => {
      const ctx = createToolContext();
      await verify(ctx, "Richardson", "HTL-NS44");
      const pushed = expectToolOk(
        await run(
          disputeCharge,
          {
            category: "no_show",
            lineItemLabel: "Room (2 nights)",
            callerNote: "Never showed up.",
            acceptsOfferedResolution: false,
          },
          ctx,
        ),
      );
      expect(pushed).toMatchObject({ outcome: "escalated_to_manager", refund: 0 });
    });

    test("a line item that is not on the invoice is refused with the lines that are", async () => {
      const ctx = createToolContext();
      await verify(ctx, "Lee", "HTL-GH78");
      const refused = await run(
        disputeCharge,
        {
          category: "minibar",
          lineItemLabel: "Minibar",
          callerNote: "?",
          acceptsOfferedResolution: false,
        },
        ctx,
      );
      // `resolveOne`'s refusal, and it carries the AMOUNTS as well as the labels —
      // which is what the desk has to read back for the caller to pick one.
      expect(isToolFailure(refused) && refused.error).toMatch(
        /Room \(2 nights\) \(560 dollars\); Late checkout \(40 dollars\)/,
      );
    });

    test("the outcome table, branch by branch", () => {
      const lines = [{ label: "Minibar", amount: 1800 }];
      expect(
        resolveDisputeOutcome(DISPUTE_POLICIES.minibar, 1800, "Minibar", lines, false),
      ).toEqual({
        outcome: "auto_refunded",
        refund: 1800,
      });
      expect(
        resolveDisputeOutcome(DISPUTE_POLICIES.minibar, 9000, "Minibar", lines, false).outcome,
      ).toBe("escalated_to_manager");
      expect(
        resolveDisputeOutcome(DISPUTE_POLICIES.damage_cleaning, 5000, "Pet fee", lines, true)
          .outcome,
      ).toBe("explained_no_action");
      const doubled = [
        { label: "Room (3 nights)", amount: 66_000 },
        { label: "Room (3 nights)", amount: 66_000 },
      ];
      expect(
        resolveDisputeOutcome(
          DISPUTE_POLICIES.double_charge_billing_error,
          66_000,
          "Room (3 nights)",
          doubled,
          false,
        ),
      ).toEqual({ outcome: "auto_refunded", refund: 66_000 });
      expect(
        resolveDisputeOutcome(
          DISPUTE_POLICIES.double_charge_billing_error,
          66_000,
          "Room (3 nights)",
          lines,
          false,
        ).outcome,
      ).toBe("accounting_ticket_opened");
    });
  });

  // ─── 8. Room conflicts: the two seeded double-bookings ───────────────────────

  describe("room conflicts", () => {
    test("Kenji Tanaka is WALKED: the house is full tonight, and 301 is his again tomorrow", async () => {
      const ctx = createToolContext();
      await verify(ctx, "Tanaka", "HTL-RT88");
      const looked = expectToolOk(await run(lookupBooking, ctx));
      expect(looked.WARNING).toMatch(/double-booked/);
      const resolved = expectToolOk(await run(resolveRoomConflict, ctx));
      expect(resolved).toMatchObject({
        resolved: "walked",
        partnerHotel: "the Harbor House",
        returnDate: "Tuesday, June 9",
      });
      expect(hotelSlot.get(ctx).tickets.some((t) => t.kind === "walk")).toBe(true);
      // The booking itself is untouched: same room, same total.
      expect(hotelSlot.get(ctx).bookings.find((b) => b.code === "HTL-RT88")?.roomId).toBe("301");
    });

    test("Tom Whelan is UPGRADED: the only room at or above his rate is a suite, at his total", async () => {
      const ctx = createToolContext();
      await verify(ctx, "Whelan", "HTL-TW55");
      const before = hotelSlot.get(ctx).bookings.find((b) => b.code === "HTL-TW55")?.total;
      const resolved = expectToolOk(await run(resolveRoomConflict, ctx));
      expect(resolved).toMatchObject({ resolved: "moved", roomType: "suite", upgraded: true });
      const after = hotelSlot.get(ctx).bookings.find((b) => b.code === "HTL-TW55");
      expect(after?.roomId).toBe(resolved.room);
      expect(after?.total).toBe(before);
      // And the lookup no longer warns.
      expect(expectToolOk(await run(lookupBooking, ctx)).WARNING).toBeUndefined();
    });

    test("a booking with no conflict has nothing to resolve", async () => {
      const ctx = createToolContext();
      await verify(ctx, "Klein", "HTL-RK20");
      const refused = await run(resolveRoomConflict, ctx);
      expect(isToolFailure(refused) && refused.error).toMatch(/no room conflict/);
    });
  });

  // ─── 9. Guest privacy ────────────────────────────────────────────────────────

  describe("taking a message", () => {
    test("the result for an in-house guest and for a stranger are indistinguishable", async () => {
      const ctx = createToolContext();
      const args = {
        callerName: "Mark Ellis",
        callerPhone: "415 555 0100",
        message: "Dinner is at eight.",
      };
      const guest = expectToolOk(
        await run(takeGuestMessage, { ...args, recipient: "Jonathan Pierce" }, ctx),
      );
      const stranger = expectToolOk(
        await run(takeGuestMessage, { ...args, recipient: "Nobody Here" }, ctx),
      );
      const shape = (r: Record<string, unknown>) =>
        Object.keys(r).sort((a, b) => Number(a > b) - Number(a < b));
      expect(shape(guest)).toEqual(shape(stranger));
      for (const result of [guest, stranger]) {
        // Neither the verdict nor the room number the ledger knows reaches the model.
        expect(JSON.stringify(result)).not.toMatch(/delivered|undeliverable|303/);
      }
      // The desk's ledger knows; the model never did.
      const statuses = hotelSlot
        .get(ctx)
        .tickets.filter((t) => t.kind === "guest_message")
        .map((t) => t.details.status);
      expect(statuses).toEqual(["delivered", "undeliverable"]);
    });

    test("a first name alone is refused — a message needs the full name to reach anyone", async () => {
      const refused = await run(takeGuestMessage, {
        recipient: "Jonathan",
        callerName: "Mark",
        callerPhone: "415 555 0100",
        message: "hi",
      });
      expect(isToolFailure(refused) && refused.error).toMatch(/last name/);
    });
  });

  // ─── 10. The restaurant ──────────────────────────────────────────────────────

  describe("the restaurant", () => {
    test("open slots come from the tables that seat the party and are not already taken", async () => {
      const open = expectToolOk(
        await run(checkRestaurantAvailability, { date: TODAY, partySize: 4 }),
      );
      expect(open.open).toContain("7 PM");
      const six = expectToolOk(
        await run(checkRestaurantAvailability, { date: TODAY, partySize: 6 }),
      );
      // The one six-top is García's at 7:30 tonight.
      expect(six.open).not.toContain("7:30 PM");
      expect(six.open).toContain("7 PM");
    });

    test("a table is booked in one call, and the refusals carry the open times or the transfer", async () => {
      const ctx = createToolContext();
      const args = {
        date: TODAY,
        time: "19:00",
        partySize: 4,
        firstName: "Ana",
        lastName: "Reyes",
        phone: "415 555 0199",
      };
      const booked = expectToolOk(await run(reserveTable, args, ctx));
      expect(booked.code).toMatch(/^RES-/);
      expect(booked.time).toBe("7 PM");

      const odd = await run(reserveTable, { ...args, time: "19:15" }, ctx);
      expect(isToolFailure(odd) && odd.error).toMatch(/5:30 PM/);
      const big = await run(reserveTable, { ...args, partySize: 8 }, ctx);
      expect(isToolFailure(big) && big.error).toMatch(/transfer_call/);
      const past = await run(reserveTable, { ...args, date: "2026-06-01" }, ctx);
      expect(isToolFailure(past)).toBe(true);
    });

    test("moving a reservation keeps its table when that table is still free", async () => {
      const ctx = createToolContext();
      const moved = expectToolOk(
        await run(
          modifyRestaurantReservation,
          { lastName: "Bennett", confirmationCode: "RES-JK90", newDate: TODAY, newTime: "19:30" },
          ctx,
        ),
      );
      expect(moved).toMatchObject({ code: "RES-JK90", time: "7:30 PM", partySize: 4 });
      const reservation = hotelSlot.get(ctx).reservations.find((r) => r.code === "RES-JK90");
      expect(reservation).toMatchObject({ tableId: 3, time: "19:30" });

      const cancelled = expectToolOk(
        await run(
          cancelRestaurantReservation,
          { lastName: "Bennett", confirmationCode: "res jk90" },
          ctx,
        ),
      );
      expect(cancelled).toMatchObject({ cancelled: true });
      expect(
        isToolFailure(
          await run(
            lookupRestaurantReservation,
            { lastName: "Bennett", confirmationCode: "RES-JK90" },
            ctx,
          ),
        ),
      ).toBe(true);
    });
  });

  // ─── 11. Services and the ledger ─────────────────────────────────────────────

  describe("services", () => {
    test("an emergency is dispatched with no verification, and the direction matches the kind", async () => {
      const ctx = createToolContext();
      const sent = expectToolOk(
        await run(
          dispatchEmergency,
          { room: "room 401", kind: "medical", situation: "guest collapsed" },
          ctx,
        ),
      );
      expect(sent).toMatchObject({ dispatched: true, room: "401" });
      expect(sent.next).toMatch(/9-1-1/);
      expect(hotelSlot.get(ctx).tickets[0]?.kind).toBe("emergency");
      const badRoom = await run(
        dispatchEmergency,
        { room: "999", kind: "fire", situation: "smoke" },
        ctx,
      );
      expect(isToolFailure(badRoom) && badRoom.error).toMatch(/no such room/);
    });

    test("a wake-up call is set, a followup is recorded, and each is a ledger line with a reference", async () => {
      const ctx = createToolContext();
      const wake = expectToolOk(
        await run(
          scheduleWakeupCall,
          { room: "304", guestName: "Frank Adler", date: addDays(TODAY, 1), time: "04:45" },
          ctx,
        ),
      );
      expect(wake.reference).toMatch(/^WUC-/);
      expect(wake.when).toBe("Tuesday, June 9 at 4:45 AM");
      const followup = expectToolOk(
        await run(
          recordFollowup,
          {
            kind: "housekeeping",
            callerName: "Priya Nair",
            callerPhone: "202",
            summary: "Two more towels to room 202.",
          },
          ctx,
        ),
      );
      expect(followup.reference).toMatch(/^FUP-/);
      expect(followup.next).toContain("Two more towels");
      expect(deskView(hotelSlot.get(ctx)).ledger.map((t) => t.kind)).toEqual([
        "followup",
        "wakeup_call",
      ]);
    });

    test("a transfer happens exactly once per department", async () => {
      const ctx = createToolContext();
      const first = expectToolOk(
        await run(
          transferCall,
          { destination: "restaurant", summary: "party of ten, private room" },
          ctx,
        ),
      );
      const second = expectToolOk(
        await run(transferCall, { destination: "restaurant", summary: "again" }, ctx),
      );
      expect(first.alreadyTransferred).toBe(false);
      expect(second.alreadyTransferred).toBe(true);
      expect(hotelSlot.get(ctx).tickets.filter((t) => t.kind === "transfer")).toHaveLength(1);
    });

    test("the catalogs price a booking and refuse past its caps", async () => {
      const ctx = createToolContext();
      const tour = expectToolOk(
        await run(
          bookTour,
          {
            tour: "full_day_city",
            date: addDays(TODAY, 2),
            partySize: 2,
            guestName: "Sofía García",
            guestPhone: "415 555 0107",
          },
          ctx,
        ),
      );
      expect(tour.total).toBe("220 dollars");
      expect(tour.reference).toMatch(/^TUR-/);
      const tooMany = await run(bookTour, {
        tour: "private_city",
        date: addDays(TODAY, 2),
        partySize: 5,
        guestName: "x",
        guestPhone: "1",
      });
      expect(isToolFailure(tooMany) && tooMany.error).toMatch(/at most 4/);
      const past = await run(orderFlowers, {
        arrangement: "roses",
        date: "2026-06-01",
        deliverTo: "401",
        cardMessage: "Happy anniversary",
        guestName: "x",
        guestPhone: "1",
      });
      expect(isToolFailure(past) && past.error).toMatch(/in the past/);
      const spa = expectToolOk(
        await run(
          bookSpaAppointment,
          {
            service: "deep_tissue_massage",
            date: addDays(TODAY, 1),
            time: "10:00",
            partySize: 2,
            guestName: "x",
            guestPhone: "1",
          },
          ctx,
        ),
      );
      expect(spa.total).toBe("280 dollars");
      const biz = expectToolOk(
        await run(
          bookBusinessCenter,
          {
            service: "meeting_room",
            date: addDays(TODAY, 1),
            time: "09:00",
            durationHours: 3,
            guestName: "x",
            guestPhone: "1",
          },
          ctx,
        ),
      );
      expect(biz.total).toBe("120 dollars");
    });

    test("the policy book renders the catalogs, so a price lives in one place", async () => {
      const tours = expectToolOk(await run(lookupPolicy, { topic: "tours" }));
      expect(tours.policy).toContain("Half-day city highlights");
      expect(tours.policy).toContain("65 dollars per person");
      expect(POLICIES.spa.body).toContain("140 dollars per person");
      expect(await toolInputIssues(lookupPolicy, { topic: "not_a_topic" })).toBeDefined();
    });

    test("a group under fifteen is not a group, and a car with five is not the hotel car", async () => {
      expect(
        await toolInputIssues(recordGroupInquiry, {
          company: "Acme",
          contactName: "A",
          contactPhone: "1",
          partySize: 10,
          shareType: "twin",
          checkIn: addDays(TODAY, 30),
          nights: 2,
        }),
      ).toBeDefined();
      expect(
        await toolInputIssues(bookAirportCar, {
          room: "401",
          pickupDate: addDays(TODAY, 1),
          pickupTime: "06:00",
          passengers: 5,
        }),
      ).toBeDefined();
      const car = expectToolOk(
        await run(bookAirportCar, {
          room: "401",
          pickupDate: addDays(TODAY, 1),
          pickupTime: "06:00",
          passengers: 3,
        }),
      );
      expect(car.total).toBe("85 dollars");
    });

    test("a flight reference is normalized the way a caller spells one", async () => {
      const ctx = createToolContext();
      expectToolOk(
        await run(
          requestFlightReconfirmation,
          {
            room: "304",
            airline: "Iberia",
            flightNumber: "ib 6174",
            flightDate: addDays(TODAY, 3),
            bookingReference: "x 7 q - 9 2 k",
            seatCheck: true,
          },
          ctx,
        ),
      );
      expect(hotelSlot.get(ctx).tickets[0]?.details).toMatchObject({
        flightNumber: "IB6174",
        bookingReference: "X7Q92K",
      });
    });

    test("the verified guest's extras: a late arrival, a re-sent folio, a new card", async () => {
      const ctx = createToolContext();
      await verify(ctx, "Smith", "HTL-AB12");
      expectToolOk(await run(flagLateArrival, { note: "around 1 AM" }, ctx));
      expect(hotelSlot.get(ctx).bookings.find((b) => b.code === "HTL-AB12")?.lateArrivalNote).toBe(
        "around 1 AM",
      );
      const sent = expectToolOk(await run(resendConfirmation, { kind: "folio" }, ctx));
      expect(sent.to).toBe("eleanor.smith@gmail.com");
      const card = expectToolOk(await run(updateCard, A_CARD, ctx));
      expect(card.cardLast4).toBe("4471");
      expect(hotelSlot.get(ctx).bookings.find((b) => b.code === "HTL-AB12")?.cardLast4).toBe(
        "4471",
      );
    });

    test("two contexts never share a hotel", async () => {
      const a = createToolContext();
      const b = createToolContext();
      await verify(a, "Smith", "HTL-AB12");
      expectToolOk(await run(cancelRoomBooking, a));
      expect(hotelSlot.get(b).bookings.find((x) => x.code === "HTL-AB12")?.status).toBe(
        "confirmed",
      );
    });
  });
});

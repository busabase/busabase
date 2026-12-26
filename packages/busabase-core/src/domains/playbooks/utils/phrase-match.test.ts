import { describe, expect, it } from "vitest";
import { matchesByWords } from "./phrase-match";

const NAME = "Log a customer call";
const DESCRIPTION =
  "Use when someone asks to log, note or write up a customer call, meeting or visit. Says how our team records it in Customer calls.";

describe("matchesByWords", () => {
  it.each([
    ["log a call", NAME],
    ["call log", NAME],
    ["log customer visit", NAME],
    ["customer calls", NAME],
    ["Write up the customer meeting", DESCRIPTION],
    ["record customer call", DESCRIPTION],
    ["customer call notes", DESCRIPTION],
    ["记录客户拜访", "登记客户拜访"],
    ["客户拜访记录", "记录客户拜访"],
    ["顧客訪問を記録", "顧客訪問の記録"],
    ["Acme 客户拜访", "记录客户拜访"],
    ["ghi lại cuộc gọi", "Ghi cuộc gọi khách hàng"],
  ])("%s finds %s", (phrase, text) => {
    expect(matchesByWords(phrase, text)).toBe(true);
  });

  it.each([
    // One shared word out of several says nothing about the job.
    ["call the printer supplier", NAME],
    ["sales call notes", NAME],
    ["customer invoice export", NAME],
    // Function words are not evidence.
    ["how do I use this for my team", DESCRIPTION],
    ["what is in it", DESCRIPTION],
    // A shared beginning is not the same word.
    ["catalog customers", NAME],
    ["logistics caller", NAME],
    ["帮我订一张机票", "登记客户拜访"],
    ["客户发票导出", "登记客户拜访"],
    ["", NAME],
    ["…", NAME],
  ])("%s does not find %s", (phrase, text) => {
    expect(matchesByWords(phrase, text)).toBe(false);
  });
});

import { describe, expect, it, vi, beforeEach } from "vitest";

// Interfaces for type safety
interface ClarityResponse<T> {
  ok: boolean;
  value: T | number; // number for error codes
}

interface Resolution {
  complaintId: number;
  resolver: string;
  solution: string;
  accepted: boolean;
  timestamp: number;
  bountyClaimed: boolean;
  voteCount: number;
  voteEndBlock: number;
}

interface Vote {
  vote: boolean;
  timestamp: number;
}

interface VoteSummary {
  approvals: number;
  rejections: number;
}

interface ContractState {
  resolutions: Map<number, Resolution>;
  proposalsByComplaint: Map<number, number[]>;
  votes: Map<string, Vote>; // Key: `${resolutionId}-${voter}`
  resolutionVotesSummary: Map<number, VoteSummary>;
  contractPaused: boolean;
  admin: string;
  nextResolutionId: number;
  nextVoteId: number;
  // Mocked external states
  userReputations: Map<string, number>;
  complaintOwners: Map<number, string>;
  complaintOpen: Map<number, boolean>;
  complaintBounties: Map<number, number>;
  mintedRewards: Map<string, number>; // recipient -> total minted
  transferredBounties: Map<string, number>; // recipient -> total transferred
  updatedReputations: Map<string, number>; // user -> total delta
}

// Mock contract implementation
class ResolutionContractMock {
  private state: ContractState = {
    resolutions: new Map(),
    proposalsByComplaint: new Map(),
    votes: new Map(),
    resolutionVotesSummary: new Map(),
    contractPaused: false,
    admin: "deployer",
    nextResolutionId: 1,
    nextVoteId: 1,
    userReputations: new Map([["resolver1", 100], ["user1", 40]]),
    complaintOwners: new Map(),
    complaintOpen: new Map(),
    complaintBounties: new Map(),
    mintedRewards: new Map(),
    transferredBounties: new Map(),
    updatedReputations: new Map(),
  };

  private MIN_REPUTATION_TO_PROPOSE = 50;
  private BASE_REWARD = 100;
  private VOTING_PERIOD = 144;
  private ERR_UNAUTHORIZED = 100;
  private ERR_NOT_FOUND = 101;
  private ERR_ALREADY_ACCEPTED = 102;
  private ERR_INVALID_COMPLAINT = 103;
  private ERR_INSUFFICIENT_REPUTATION = 104;
  private ERR_PAUSED = 105;
  private ERR_INVALID_BOUNTY = 106;
  private ERR_ALREADY_PROPOSED = 107;
  private ERR_VOTE_EXPIRED = 108;
  private ERR_INVALID_VOTE = 109;

  // Mocked block height
  private currentBlockHeight = 1000;

  private setBlockHeight(height: number) {
    this.currentBlockHeight = height;
  }

  public isComplaintOpen(complaintId: number): ClarityResponse<boolean> {
    const isOpen = this.state.complaintOpen.get(complaintId);
    return typeof isOpen === "boolean" ? { ok: true, value: isOpen } : { ok: false, value: this.ERR_NOT_FOUND };
  }

  private getComplaintOwner(complaintId: number): ClarityResponse<string | null> {
    const owner = this.state.complaintOwners.get(complaintId);
    return owner ? { ok: true, value: owner } : { ok: false, value: this.ERR_NOT_FOUND };
  }

  private getUserReputation(user: string): ClarityResponse<number | null> {
    const rep = this.state.userReputations.get(user);
    return rep !== undefined ? { ok: true, value: rep } : { ok: false, value: this.ERR_NOT_FOUND };
  }

  private updateReputation(user: string, delta: number): ClarityResponse<boolean> {
    const currentDelta = this.state.updatedReputations.get(user) ?? 0;
    this.state.updatedReputations.set(user, currentDelta + delta);
    const currentRep = this.state.userReputations.get(user) ?? 0;
    this.state.userReputations.set(user, currentRep + delta);
    return { ok: true, value: true };
  }

  private mintReward(recipient: string, amount: number): ClarityResponse<boolean> {
    const current = this.state.mintedRewards.get(recipient) ?? 0;
    this.state.mintedRewards.set(recipient, current + amount);
    return { ok: true, value: true };
  }

  private transferBounty(complaintId: number, recipient: string): ClarityResponse<boolean> {
    const bounty = this.state.complaintBounties.get(complaintId) ?? 0;
    if (bounty <= 0) return { ok: false, value: this.ERR_INVALID_BOUNTY };
    const current = this.state.transferredBounties.get(recipient) ?? 0;
    this.state.transferredBounties.set(recipient, current + bounty);
    return { ok: true, value: true };
  }

  private getComplaintBounty(complaintId: number): ClarityResponse<number | null> {
    const bounty = this.state.complaintBounties.get(complaintId);
    return bounty !== undefined ? { ok: true, value: bounty } : { ok: false, value: this.ERR_NOT_FOUND };
  }

  private closeComplaint(complaintId: number): ClarityResponse<boolean> {
    this.state.complaintOpen.set(complaintId, false);
    return { ok: true, value: true };
  }

  pauseContract(caller: string): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.contractPaused = true;
    return { ok: true, value: true };
  }

  unpauseContract(caller: string): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.contractPaused = false;
    return { ok: true, value: true };
  }

  setAdmin(caller: string, newAdmin: string): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.admin = newAdmin;
    return { ok: true, value: true };
  }

  proposeResolution(caller: string, complaintId: number, solution: string): ClarityResponse<number> {
    if (this.state.contractPaused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    const isOpenResp = this.isComplaintOpen(complaintId);
    if (!isOpenResp.ok || !isOpenResp.value) {
      return { ok: false, value: this.ERR_INVALID_COMPLAINT };
    }
    const repResp = this.getUserReputation(caller);
    if (!repResp.ok || (repResp.value as number) < this.MIN_REPUTATION_TO_PROPOSE) {
      return { ok: false, value: this.ERR_INSUFFICIENT_REPUTATION };
    }
    const resId = this.state.nextResolutionId;
    const currentProposals = this.state.proposalsByComplaint.get(complaintId) ?? [];
    if (currentProposals.includes(resId)) {
      return { ok: false, value: this.ERR_ALREADY_PROPOSED };
    }
    this.state.resolutions.set(resId, {
      complaintId,
      resolver: caller,
      solution,
      accepted: false,
      timestamp: this.currentBlockHeight,
      bountyClaimed: false,
      voteCount: 0,
      voteEndBlock: this.currentBlockHeight + this.VOTING_PERIOD,
    });
    this.state.proposalsByComplaint.set(complaintId, [...currentProposals, resId]);
    this.state.nextResolutionId += 1;
    return { ok: true, value: resId };
  }

  voteOnResolution(caller: string, resId: number, approve: boolean): ClarityResponse<boolean> {
    if (this.state.contractPaused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    const resolution = this.state.resolutions.get(resId);
    if (!resolution) {
      return { ok: false, value: this.ERR_NOT_FOUND };
    }
    if (this.currentBlockHeight >= resolution.voteEndBlock) {
      return { ok: false, value: this.ERR_VOTE_EXPIRED };
    }
    if (resolution.accepted) {
      return { ok: false, value: this.ERR_ALREADY_ACCEPTED };
    }
    const voteKey = `${resId}-${caller}`;
    if (this.state.votes.has(voteKey)) {
      return { ok: false, value: this.ERR_INVALID_VOTE };
    }
    this.state.votes.set(voteKey, {
      vote: approve,
      timestamp: this.currentBlockHeight,
    });
    let summary = this.state.resolutionVotesSummary.get(resId) ?? { approvals: 0, rejections: 0 };
    if (approve) {
      summary.approvals += 1;
    } else {
      summary.rejections += 1;
    }
    this.state.resolutionVotesSummary.set(resId, summary);
    resolution.voteCount += 1;
    return { ok: true, value: true };
  }

  acceptResolution(caller: string, resId: number): ClarityResponse<number> {
    if (this.state.contractPaused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    const resolution = this.state.resolutions.get(resId);
    if (!resolution) {
      return { ok: false, value: this.ERR_NOT_FOUND };
    }
    const ownerResp = this.getComplaintOwner(resolution.complaintId);
    if (!ownerResp.ok || ownerResp.value !== caller) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    if (resolution.accepted) {
      return { ok: false, value: this.ERR_ALREADY_ACCEPTED };
    }
    const summary = this.state.resolutionVotesSummary.get(resId) ?? { approvals: 0, rejections: 0 };
    if (summary.approvals < summary.rejections) {
      return { ok: false, value: this.ERR_INVALID_VOTE };
    }
    resolution.accepted = true;
    this.mintReward(resolution.resolver, this.BASE_REWARD);
    const bountyResp = this.getComplaintBounty(resolution.complaintId);
    let bounty = 0;
    if (bountyResp.ok && (bountyResp.value as number) > 0) {
      this.transferBounty(resolution.complaintId, resolution.resolver);
      bounty = bountyResp.value as number;
    }
    this.updateReputation(resolution.resolver, 10);
    this.closeComplaint(resolution.complaintId);
    return { ok: true, value: this.BASE_REWARD + bounty };
  }

  rejectResolution(caller: string, resId: number): ClarityResponse<boolean> {
    if (this.state.contractPaused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    const resolution = this.state.resolutions.get(resId);
    if (!resolution) {
      return { ok: false, value: this.ERR_NOT_FOUND };
    }
    const ownerResp = this.getComplaintOwner(resolution.complaintId);
    if (!ownerResp.ok || ownerResp.value !== caller) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    if (resolution.accepted) {
      return { ok: false, value: this.ERR_ALREADY_ACCEPTED };
    }
    resolution.accepted = false;
    this.updateReputation(resolution.resolver, -5);
    return { ok: true, value: true };
  }

  getResolutionDetails(resId: number): ClarityResponse<Resolution | null> {
    return { ok: true, value: this.state.resolutions.get(resId) ?? null };
  }

  getProposalsForComplaint(complaintId: number): ClarityResponse<number[] | null> {
    return { ok: true, value: this.state.proposalsByComplaint.get(complaintId) ?? null };
  }

  getVoteSummary(resId: number): ClarityResponse<VoteSummary | null> {
    return { ok: true, value: this.state.resolutionVotesSummary.get(resId) ?? null };
  }

  getUserVote(resId: number, voter: string): ClarityResponse<Vote | null> {
    const voteKey = `${resId}-${voter}`;
    return { ok: true, value: this.state.votes.get(voteKey) ?? null };
  }

  isContractPaused(): ClarityResponse<boolean> {
    return { ok: true, value: this.state.contractPaused };
  }

  getAdmin(): ClarityResponse<string> {
    return { ok: true, value: this.state.admin };
  }

  getNextResolutionId(): ClarityResponse<number> {
    return { ok: true, value: this.state.nextResolutionId };
  }

  // Helper for tests: get minted rewards
  getMintedRewards(recipient: string): number {
    return this.state.mintedRewards.get(recipient) ?? 0;
  }

  // Helper for tests: get transferred bounties
  getTransferredBounties(recipient: string): number {
    return this.state.transferredBounties.get(recipient) ?? 0;
  }

  // Helper for tests: get updated reputations delta
  getUpdatedReputations(user: string): number {
    return this.state.updatedReputations.get(user) ?? 0;
  }
}

// Test setup
const accounts = {
  deployer: "deployer",
  owner: "owner1",
  resolver: "resolver1",
  voter1: "voter1",
  voter2: "voter2",
  unauthorized: "unauthorized",
  user1: "user1",
};

describe("ResolutionContract", () => {
  let contract: ResolutionContractMock;

  beforeEach(() => {
    contract = new ResolutionContractMock();
    // Reset mocks
    vi.resetAllMocks();
    // Setup initial state
    contract["state"].complaintOwners.set(1, accounts.owner);
    contract["state"].complaintOpen.set(1, true);
    contract["state"].complaintBounties.set(1, 50);
    contract["setBlockHeight"](1000);
  });

  it("should initialize correctly", () => {
    expect(contract.isContractPaused()).toEqual({ ok: true, value: false });
    expect(contract.getAdmin()).toEqual({ ok: true, value: "deployer" });
    expect(contract.getNextResolutionId()).toEqual({ ok: true, value: 1 });
  });

  it("should allow admin to pause and unpause", () => {
    let pause = contract.pauseContract(accounts.deployer);
    expect(pause).toEqual({ ok: true, value: true });
    expect(contract.isContractPaused()).toEqual({ ok: true, value: true });

    let proposeDuringPause = contract.proposeResolution(accounts.resolver, 1, "Solution");
    expect(proposeDuringPause).toEqual({ ok: false, value: 105 });

    let unpause = contract.unpauseContract(accounts.deployer);
    expect(unpause).toEqual({ ok: true, value: true });
    expect(contract.isContractPaused()).toEqual({ ok: true, value: false });
  });

  it("should prevent non-admin from pausing", () => {
    let pause = contract.pauseContract(accounts.unauthorized);
    expect(pause).toEqual({ ok: false, value: 100 });
  });

  it("should allow qualified resolver to propose resolution", () => {
    let propose = contract.proposeResolution(accounts.resolver, 1, "Detailed solution");
    expect(propose).toEqual({ ok: true, value: 1 });
    let details = contract.getResolutionDetails(1);
    expect(details).toEqual({
      ok: true,
      value: expect.objectContaining({
        complaintId: 1,
        resolver: accounts.resolver,
        solution: "Detailed solution",
        accepted: false,
        voteCount: 0,
      }),
    });
    let proposals = contract.getProposalsForComplaint(1);
    expect(proposals).toEqual({ ok: true, value: [1] });
  });

  it("should prevent low-reputation user from proposing", () => {
    let propose = contract.proposeResolution(accounts.user1, 1, "Solution");
    expect(propose).toEqual({ ok: false, value: 104 });
  });

  it("should allow voting on resolution", () => {
    contract.proposeResolution(accounts.resolver, 1, "Solution");
    let vote1 = contract.voteOnResolution(accounts.voter1, 1, true);
    expect(vote1).toEqual({ ok: true, value: true });
    let vote2 = contract.voteOnResolution(accounts.voter2, 1, false);
    expect(vote2).toEqual({ ok: true, value: true });

    let summary = contract.getVoteSummary(1);
    expect(summary).toEqual({ ok: true, value: { approvals: 1, rejections: 1 } });

    let userVote = contract.getUserVote(1, accounts.voter1);
    expect(userVote).toEqual({ ok: true, value: { vote: true, timestamp: 1000 } });
  });

  it("should prevent double voting", () => {
    contract.proposeResolution(accounts.resolver, 1, "Solution");
    contract.voteOnResolution(accounts.voter1, 1, true);
    let doubleVote = contract.voteOnResolution(accounts.voter1, 1, false);
    expect(doubleVote).toEqual({ ok: false, value: 109 });
  });

  it("should prevent voting after expiration", () => {
    contract.proposeResolution(accounts.resolver, 1, "Solution");
    contract["setBlockHeight"](1000 + 145);
    let vote = contract.voteOnResolution(accounts.voter1, 1, true);
    expect(vote).toEqual({ ok: false, value: 108 });
  });

  it("should allow owner to accept resolution with positive votes", () => {
    contract.proposeResolution(accounts.resolver, 1, "Solution");
    contract.voteOnResolution(accounts.voter1, 1, true);
    contract.voteOnResolution(accounts.voter2, 1, true);

    let accept = contract.acceptResolution(accounts.owner, 1);
    expect(accept).toEqual({ ok: true, value: 150 }); // BASE 100 + bounty 50

    let details = contract.getResolutionDetails(1);
    expect(details).toEqual({
      ok: true,
      value: expect.objectContaining({ accepted: true }),
    });

    expect(contract.getMintedRewards(accounts.resolver)).toBe(100);
    expect(contract.getTransferredBounties(accounts.resolver)).toBe(50);
    expect(contract.getUpdatedReputations(accounts.resolver)).toBe(10);
    expect(contract.isComplaintOpen(1)).toEqual({ ok: true, value: false });
  });

  it("should prevent acceptance if rejections outweigh approvals", () => {
    contract.proposeResolution(accounts.resolver, 1, "Solution");
    contract.voteOnResolution(accounts.voter1, 1, false);
    contract.voteOnResolution(accounts.voter2, 1, false);

    let accept = contract.acceptResolution(accounts.owner, 1);
    expect(accept).toEqual({ ok: false, value: 109 });
  });

  it("should allow owner to reject resolution", () => {
    contract.proposeResolution(accounts.resolver, 1, "Solution");
    let reject = contract.rejectResolution(accounts.owner, 1);
    expect(reject).toEqual({ ok: true, value: true });

    let details = contract.getResolutionDetails(1);
    expect(details).toEqual({
      ok: true,
      value: expect.objectContaining({ accepted: false }),
    });
    expect(contract.getUpdatedReputations(accounts.resolver)).toBe(-5);
  });

  it("should prevent unauthorized from accepting/rejecting", () => {
    contract.proposeResolution(accounts.resolver, 1, "Solution");
    let accept = contract.acceptResolution(accounts.unauthorized, 1);
    expect(accept).toEqual({ ok: false, value: 100 });

    let reject = contract.rejectResolution(accounts.unauthorized, 1);
    expect(reject).toEqual({ ok: false, value: 100 });
  });
});
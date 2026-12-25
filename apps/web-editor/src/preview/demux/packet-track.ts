/** A compressed sound track as a list of packets, for decoding part of it. */

/**
 * A track whose packets all decode to the same number of frames, one entry per packet in play
 * order.
 */
export interface PacketTrack {
  readonly config: AudioDecoderConfig;
  /** Byte offset of each packet in the file: of those found so far, see {@link locate}. */
  readonly offsets: ArrayLike<number>;
  /** Bytes in each packet. */
  readonly sizes: ArrayLike<number>;
  /** Sample frames a packet decodes to. */
  readonly framesPerPacket: number;
  /** The decoded frame the track's sound starts at: what the encoder put before it is not heard. */
  readonly firstFrame: number;
  /** How many decoded frames from there are the track's sound. */
  readonly frameCount: number;
  /** The packet decoding has to start at for the sound of `packet`, which depends on earlier ones. */
  firstToDecode(packet: number): number;
  /**
   * Find the first `count` packets, in a file that has no index of them; absent when they are
   * listed already.
   *
   * @param wanted - Asked before each read; `false` abandons it, keeping what was found.
   * @returns Whether they were found, not abandoned.
   * @throws Error when the file cannot be read, or holds fewer than it says.
   */
  locate?(count: number, wanted: () => boolean): Promise<boolean>;
}

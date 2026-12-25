/** A compressed sound track as a list of packets, for decoding part of it. */

/**
 * A track whose packets all decode to the same number of frames, one entry per packet in play
 * order.
 */
export interface PacketTrack {
  readonly config: AudioDecoderConfig;
  /** Byte offset of each packet in the file. */
  readonly offsets: Float64Array;
  /** Bytes in each packet. */
  readonly sizes: Uint32Array;
  /** Sample frames a packet decodes to. */
  readonly framesPerPacket: number;
  /** Packets before a packet that its sound depends on: decoded first, and their sound dropped. */
  readonly primingPackets: number;
  /** The decoded frame the track's sound starts at: what the encoder put before it is not heard. */
  readonly firstFrame: number;
  /** How many decoded frames from there are the track's sound. */
  readonly frameCount: number;
}

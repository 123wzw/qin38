export const MessageType = {
  PING: 'ping',
  PONG: 'pong',
  FIND_NODE: 'find_node',
  FIND_NODE_RESP: 'find_node_resp',
  FIND_VALUE: 'find_value',
  FIND_VALUE_RESP: 'find_value_resp',
  STORE: 'store',
  STORE_RESP: 'store_resp',
  GET_CHUNK: 'get_chunk',
  GET_CHUNK_RESP: 'get_chunk_resp',
  ANNOUNCE_FILE: 'announce_file',
  ANNOUNCE_FILE_RESP: 'announce_file_resp',
  GET_PEERS: 'get_peers',
  GET_PEERS_RESP: 'get_peers_resp',
  GET_FILE_INFO: 'get_file_info',
  GET_FILE_INFO_RESP: 'get_file_info_resp',
  SEARCH: 'search',
  SEARCH_RESP: 'search_resp'
};

export function createMessage(type, payload = {}) {
  return {
    type,
    id: Math.random().toString(36).slice(2),
    timestamp: Date.now(),
    payload
  };
}

export function serializeMessage(msg) {
  return JSON.stringify(msg);
}

export function parseMessage(data) {
  if (typeof data === 'string') {
    return JSON.parse(data);
  }
  return JSON.parse(new TextDecoder().decode(data));
}

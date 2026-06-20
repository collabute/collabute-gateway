import { Injectable, Logger } from '@nestjs/common';

export interface CannyPost {
  id: string;
  title: string;
  details: string;
  status: string;
  score: number;
  commentCount: number;
  board: {
    id: string;
    name: string;
  };
  author: {
    id: string;
    name: string;
    email: string;
  };
  created: string;
  url: string;
}

export interface CannyComment {
  id: string;
  value: string;
  author: {
    id: string;
    name: string;
    email: string;
  };
  created: string;
}

@Injectable()
export class CannyProvider {
  private readonly logger = new Logger(CannyProvider.name);
  private readonly baseUrl = 'https://canny.io/api/v1';

  /**
   * Get all posts from Canny
   */
  async getPosts(
    accessToken: string,
    options: {
      boardId?: string;
      status?: string;
      limit?: number;
      skip?: number;
    } = {},
  ): Promise<CannyPost[]> {
    const limit = options.limit ?? 100;
    const skip = options.skip ?? 0;

    const params = new URLSearchParams({
      apiKey: accessToken,
      limit: limit.toString(),
      skip: skip.toString(),
    });

    if (options.boardId) {
      params.append('boardID', options.boardId);
    }
    if (options.status) {
      params.append('status', options.status);
    }

    try {
      const response = await fetch(`${this.baseUrl}/posts/list?${params}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
      });

      if (!response.ok) {
        throw new Error(`Canny API error: ${response.status}`);
      }

      const data = await response.json();
      return data.posts || [];
    } catch (error) {
      this.logger.error('Failed to fetch Canny posts', error);
      throw error;
    }
  }

  /**
   * Get comments for a post
   */
  async getPostComments(accessToken: string, postId: string): Promise<CannyComment[]> {
    const params = new URLSearchParams({
      apiKey: accessToken,
      postID: postId,
    });

    try {
      const response = await fetch(`${this.baseUrl}/comments/list?${params}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
      });

      if (!response.ok) {
        throw new Error(`Canny API error: ${response.status}`);
      }

      const data = await response.json();
      return data.comments || [];
    } catch (error) {
      this.logger.error(`Failed to fetch Canny comments for post ${postId}`, error);
      throw error;
    }
  }

  /**
   * Get all boards
   */
  async getBoards(accessToken: string): Promise<Array<{ id: string; name: string }>> {
    const params = new URLSearchParams({
      apiKey: accessToken,
    });

    try {
      const response = await fetch(`${this.baseUrl}/boards/list?${params}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
      });

      if (!response.ok) {
        throw new Error(`Canny API error: ${response.status}`);
      }

      const data = await response.json();
      return data.boards || [];
    } catch (error) {
      this.logger.error('Failed to fetch Canny boards', error);
      throw error;
    }
  }

  /**
   * Setup webhook for real-time updates
   */
  async setupWebhook(_accessToken: string, _webhookUrl: string): Promise<string> {
    // Note: Canny doesn't have a programmatic webhook API
    // Webhooks must be configured in the Canny dashboard
    this.logger.warn('Canny webhooks must be configured manually in the dashboard');
    return '';
  }

  /**
   * Convert Canny post to feedback format
   */
  formatPostAsFeedback(post: CannyPost): {
    sourceId: string;
    title: string;
    content: string;
    sourceUrl: string;
    voteCount: number;
    submittedByEmail: string;
    submittedByName: string;
    submittedAt: Date;
    externalMetadata: Record<string, unknown>;
  } {
    return {
      sourceId: post.id,
      title: post.title,
      content: post.details,
      sourceUrl: post.url,
      voteCount: post.score,
      submittedByEmail: post.author.email,
      submittedByName: post.author.name,
      submittedAt: new Date(post.created),
      externalMetadata: {
        status: post.status,
        board: post.board,
        commentCount: post.commentCount,
      },
    };
  }
}
